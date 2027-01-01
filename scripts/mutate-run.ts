/**
 * The judging half of scripts/mutate.ts, apart from the processes and files it
 * touches so a test can drive it: the unmutated controls, then each mutant.
 *
 * A mutant is killed by a FAILING run, so every distinct run a mutant will
 * make (its config, or none for the unit suite, and its test list) must pass
 * UNMUTATED first, before any file is changed: a database run without
 * TEST_DATABASE_URL, or a unit test that is already red, fails every time and
 * would otherwise read as every mutant of it killed. A failing control is a
 * refusal (exit 2) and no mutant is planted.
 *
 * The controls of one suite are ONE vitest run over all their test files (the
 * database ones on copies of one migrated template, test/template-db.ts), and
 * the first database run is made once more as the mutants make it, from empty.
 * One run per test file, each from empty, was 40 % of a shard's time (247 of
 * 625 s on average over four shards of v0.38.0).
 */
export type Mutant = { readonly name: string; readonly from: string; readonly to: string; readonly file?: string; readonly tests?: readonly string[]; readonly config?: string };

export type MutateIo = {
  /** One vitest run; `config` undefined is the unit suite; `batch` is a control over many files. The status is the process's. */
  readonly run: (config: string | undefined, tests: readonly string[], batch?: boolean) => number | null;
  /** What the last run printed: a refused control names its failing test from it. */
  readonly said?: () => string;
  readonly read: (file: string) => string;
  readonly write: (file: string, text: string) => void;
  readonly log: (line: string) => void;
  /** told each judged mutant's seconds (its plant, run and restore), for --costs-out. */
  readonly cost?: (name: string, seconds: number) => void;
  /** told each mutant a test failed on, for --killed-out. */
  readonly killed?: (name: string) => void;
  /** Milliseconds, for `cost`; Date.now when absent. */
  readonly clock?: () => number;
};

export type MutateResult = { readonly code: 0 | 1 | 2; readonly killed: number; readonly survived: number };

/**
 * One slice of the set, for a release that runs it in parallel jobs: shard
 * `index` of `count` (1-based). The slices of 1..count are disjoint and
 * together the whole list, whatever its length (test/mutants.test.ts holds the
 * real list to it).
 *
 * The slices are cut by COST, not by position: scripts/mutant-costs.tsv
 * holds the seconds each mutant's run took in a release, and `planShards`
 * deals the mutants, dearest first, to the shard that ends cheapest with it, a
 * shard paying a control run the first time it takes a mutant of that run.
 * Round-robin by position left v0.4.0's slowest shard at 45 minutes beside
 * three at 26, and every shard paid all 33 controls.
 */
export type Shard = { readonly index: number; readonly count: number };

/** `k/n` with integers 1 <= k <= n, or null. */
export function parseShard(raw: string): Shard | null {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw);
  if (m === null) return null;
  const index = Number(m[1]);
  const count = Number(m[2]);
  return index <= count ? { index, count } : null;
}

/** Seconds per mutant name. */
export type Costs = ReadonlyMap<string, number>;

/**
 * scripts/mutant-costs.tsv: `<seconds>\t<mutant name>` a line; `#` lines and
 * blank lines are ignored. A malformed line, a negative or non-finite cost or
 * a name given twice throws: a cost file that cannot be read is a refusal,
 * never a silent fallback.
 */
export function parseCosts(text: string): Map<string, number> {
  const out = new Map<string, number>();
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "" || line.startsWith("#")) return;
    const tab = line.indexOf("\t");
    const seconds = tab > 0 ? Number(line.slice(0, tab)) : Number.NaN;
    const name = tab > 0 ? line.slice(tab + 1) : "";
    if (!Number.isFinite(seconds) || seconds < 0 || name === "") throw new Error(`mutant costs line ${String(i + 1)}: expected <seconds>\\t<name>, got ${JSON.stringify(line)}`);
    if (out.has(name)) throw new Error(`mutant costs line ${String(i + 1)}: ${JSON.stringify(name)} is given twice`);
    out.set(name, seconds);
  });
  return out;
}

/** The cost file's text: sorted by name, one decimal, so a regenerated file diffs by line. */
export function formatCosts(costs: Costs): string {
  const names = [...costs.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `# seconds\tmutant (npm run mutate -- --costs-out; regenerated from a night)\n${names.map((n) => `${(costs.get(n) ?? 0).toFixed(1)}\t${n}`).join("\n")}\n`;
}

/** What a vitest run says of its failing tests: the files, and the lines from its first FAIL on, without colours, at most `most`. */
export function failureOf(said: string, most = 30): { readonly files: readonly string[]; readonly lines: readonly string[] } {
  const lines = said.replace(/\u001B\[[0-9;]*m/g, "").split("\n").map((l) => l.trimEnd()).filter((l) => l !== "");
  const files = new Set(lines.map((l) => /^\s*FAIL\s+(\S+)/.exec(l)?.[1]).filter((f) => f !== undefined));
  const at = lines.findIndex((l) => /^\s*FAIL\s/.test(l));
  return { files: [...files], lines: at < 0 ? lines.slice(-most) : lines.slice(at, at + most) };
}

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 1;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  const at = (i: number): number => v[i] ?? 0;
  return v.length % 2 === 1 ? at(mid) : (at(mid - 1) + at(mid)) / 2;
};

const runKey = (m: Mutant, defaults: { readonly tests: readonly string[] }): string => JSON.stringify([m.config ?? null, m.tests ?? defaults.tests]);

/** What one more database test file adds to a shard's control run at most: 5.8 s is the median of 150 files on the template (CI, 2026-12-24). */
export const CONTROL_S = 6;

export type ShardPlan = {
  /** The shard (0-based) of the mutant at each position. */
  readonly assign: readonly number[];
  /** Each shard's planned seconds: its mutants and its control runs. */
  readonly loads: readonly number[];
};

/**
 * The cost-balanced cut. A mutant costs its seconds in `costs`, or, missing
 * there (a new mutant), the median of the listed mutants of its run, else of its
 * suite (a database mutant takes thirty times a unit one's seconds), else of all;
 * a control run costs the median of its run's mutants, at most CONTROL_S. Mutants are dealt
 * dearest first (equal costs by position), each to the shard whose load after
 * taking it is least (equal loads to the lowest shard): one cut for a given
 * list and file, on every machine.
 */
export function planShards(mutants: readonly Mutant[], count: number, costs: Costs, defaults: { readonly tests: readonly string[] }): ShardPlan {
  const known = new Map<string, number[]>();
  const groups = (m: Mutant): string[] => [runKey(m, defaults), m.config ?? "", "all"];
  for (const m of mutants) {
    const c = costs.get(m.name);
    if (c !== undefined) for (const g of groups(m)) known.set(g, [...(known.get(g) ?? []), c]);
  }
  const fallback = new Map([...known].map(([g, v]) => [g, median(v)] as const));
  const costOf = (m: Mutant): number => costs.get(m.name) ?? groups(m).map((g) => fallback.get(g)).find((c) => c !== undefined) ?? median([]);
  const items = mutants.map((m, i) => ({ i, run: runKey(m, defaults), cost: costOf(m) }));
  const byRun = new Map<string, number[]>();
  for (const it of items) byRun.set(it.run, [...(byRun.get(it.run) ?? []), it.cost]);
  const control = new Map([...byRun].map(([k, v]) => [k, Math.min(median(v), CONTROL_S)] as const));
  const shards = Array.from({ length: count }, () => ({ load: 0, runs: new Set<string>() }));
  const assign = Array.from({ length: mutants.length }, () => 0);
  for (const it of [...items].sort((a, b) => b.cost - a.cost || a.i - b.i)) {
    let best = 0;
    let bestLoad = Infinity;
    shards.forEach((sh, s) => {
      const after = sh.load + it.cost + (sh.runs.has(it.run) ? 0 : (control.get(it.run) ?? 0));
      if (after < bestLoad) [best, bestLoad] = [s, after];
    });
    assign[it.i] = best;
    const chosen = shards[best];
    if (chosen !== undefined) {
      chosen.load = bestLoad;
      chosen.runs.add(it.run);
    }
  }
  return { assign, loads: shards.map((sh) => sh.load) };
}

/**
 * The next cost file: the old one with the seconds the shards measured, each counted on the middle runner. A shard's
 * runner is as slow as its known mutants took longer than the file says, and the middle one is the median shard; the
 * seconds of a fast and of a slow runner side by side would cut the next shards wrong (1.45 to 0.7 in v0.40.0's run).
 * A mutant that is no longer listed is left out, one that was not measured keeps the file's seconds, slowed as the median was.
 */
export function nextCosts(old: Costs, shards: readonly Costs[], listed: ReadonlySet<string>): Map<string, number> {
  const slowness = (sh: Costs): number | null => {
    const known = [...sh].filter(([n]) => (old.get(n) ?? 0) > 0);
    const before = known.reduce((t, [n]) => t + (old.get(n) ?? 0), 0);
    return before === 0 ? null : known.reduce((t, [, s]) => t + s, 0) / before;
  };
  const speeds = shards.map(slowness);
  const all = speeds.filter((s) => s !== null && s > 0) as number[];
  const middle = median(all);
  const out = new Map([...old].filter(([n]) => listed.has(n)).map(([n, s]) => [n, s * middle] as const));
  shards.forEach((sh, i) => {
    const speed = speeds[i] ?? middle;
    for (const [n, s] of sh) if (listed.has(n)) out.set(n, speed > 0 ? (s * middle) / speed : s);
  });
  return out;
}

/** The mutants of `shard`, in list order, as `planShards` cuts them. */
export function shardOf(mutants: readonly Mutant[], shard: Shard, costs: Costs, defaults: { readonly tests: readonly string[] }): Mutant[] {
  const { assign } = planShards(mutants, shard.count, costs, defaults);
  return mutants.filter((_, i) => assign[i] === shard.index - 1);
}

/** The distinct (config, tests) runs of the selected mutants, in first-seen order. */
export function controlRuns(mutants: readonly Mutant[], defaults: { readonly tests: readonly string[] }): Array<readonly [string | undefined, readonly string[]]> {
  const seen = new Map<string, readonly [string | undefined, readonly string[]]>();
  for (const m of mutants) {
    const run = [m.config, m.tests ?? defaults.tests] as const;
    seen.set(JSON.stringify([m.config ?? null, run[1]]), run);
  }
  return [...seen.values()];
}

/**
 * Runs the controls, then every mutant, restoring each file after its mutant
 * and on any way out. `originals` is the caller's, so it can restore the files
 * on an interrupt too.
 */
export function runMutants(mutants: readonly Mutant[], defaults: { readonly file: string; readonly tests: readonly string[] }, io: MutateIo, originals: Map<string, string> = new Map()): MutateResult {
  const bySuite = new Map<string | undefined, Array<readonly string[]>>();
  for (const [config, tests] of controlRuns(mutants, defaults)) bySuite.set(config, [...(bySuite.get(config) ?? []), tests]);
  for (const [config, runs] of bySuite) {
    const under = config ?? "the unit config";
    const refuse = (what: string, why: readonly string[]): MutateResult => {
      for (const l of why) io.log(`    | ${l}`);
      io.log(`✗ refused: ${what} UNMUTATED under ${under}${config === undefined ? "" : " (TEST_DATABASE_URL and psql set?)"} — no mutant of it can be judged`);
      return { code: 2, killed: 0, survived: 0 };
    };
    const files = [...new Set(runs.flat())];
    if (io.run(config, files, true) !== 0) {
      const batch = failureOf(io.said?.() ?? "");
      // the batch ends at its first failing test, which its output names: the runs with it are asked alone, or every run where it names none of theirs
      const named = runs.filter((tests) => batch.files.some((f) => tests.includes(f)));
      const alone = named.length === 0 ? runs : named;
      const red = alone.find((tests) => io.run(config, tests) !== 0);
      // a batch that is red though the run alone is green is a refusal as well
      if (red === undefined) return refuse(`${batch.files.length === 0 ? files.join(" ") : batch.files.join(" ")} fails in the run over all ${String(files.length)} files, and passes alone,`, batch.lines);
      const own = failureOf(io.said?.() ?? "");
      return refuse(`${(own.files.length === 0 ? red : own.files).join(" ")} fails`, own.lines);
    }
    io.log(`  control: ${files.join(" ")} pass${files.length === 1 ? "es" : ""} unmutated under ${under}`);
    // a database mutant's run migrates from empty, not from the template: one such run must pass as well
    const first = runs[0];
    if (config === undefined || first === undefined) continue;
    if (io.run(config, first) !== 0) return refuse(`${first.join(" ")}, from an empty database, fails`, failureOf(io.said?.() ?? "").lines);
    io.log(`  control: ${first.join(" ")} passes unmutated from an empty database`);
  }
  const restore = (): void => {
    for (const [f, s] of originals) io.write(f, s);
  };
  let survived = 0;
  let killed = 0;
  try {
    for (const m of mutants) {
      const file = m.file ?? defaults.file;
      const original = originals.get(file) ?? io.read(file);
      originals.set(file, original);
      // A pattern found more than once would plant its bug at the first match,
      // which need not be the place its name says (0309's GeoNames mutant
      // changed DELFI static's row): it is judged as a survivor, like one found
      // nowhere, and nothing is planted.
      const found = original.split(m.from).length - 1;
      if (found !== 1) {
        io.log(`  ? ${m.name}: the pattern ${found === 0 ? "no longer matches" : `matches ${String(found)} places of`} ${file} — fix the mutant`);
        survived += 1;
        continue;
      }
      // A function, so a `$$` in the replacement is two dollars and not a replacement pattern.
      const mutated = original.replace(m.from, () => m.to);
      if (mutated === original) {
        io.log(`  ? ${m.name}: the mutant changes nothing in ${file} — fix the mutant`);
        survived += 1;
        continue;
      }
      const t0 = (io.clock ?? Date.now)();
      io.write(file, mutated);
      const status = io.run(m.config, m.tests ?? defaults.tests);
      restore();
      io.cost?.(m.name, ((io.clock ?? Date.now)() - t0) / 1000);
      if (status === 0) {
        io.log(`  ✗ SURVIVED: ${m.name}`);
        survived += 1;
      } else {
        io.log(`  ✓ killed: ${m.name}`);
        io.killed?.(m.name);
        killed += 1;
      }
    }
  } finally {
    restore();
  }
  io.log(`${survived === 0 ? "✓" : "✗"} mutants: ${String(killed)} killed, ${String(survived)} survived`);
  return { code: survived === 0 ? 0 : 1, killed, survived };
}

/**
 * The files the selected mutants plant into (each mutant's own file, else the default), in order, once each.
 */
export function mutantFiles(mutants: readonly Mutant[], defaults: { readonly file: string }): string[] {
  return [...new Set(mutants.map((m) => m.file ?? defaults.file))];
}

/**
 * The files among `files` whose working copy is not git HEAD's (`head` returns null for a file HEAD does not hold).
 * A run refuses to start on any: a mutant planted into an edited file would be restored to the edit, and a run
 * that died mid-mutant leaves its mutant in the file, which the next run must not take for the original.
 */
export function dirtyFiles(files: readonly string[], head: (f: string) => string | null, work: (f: string) => string): string[] {
  return files.filter((f) => head(f) !== work(f));
}

/** The signals on which a run writes every planted file back, then exits 128 + the signal's number. */
export const RESTORE_SIGNALS = { SIGINT: 2, SIGHUP: 1, SIGTERM: 15 } as const;
export type RestoreSignal = keyof typeof RESTORE_SIGNALS;

/**
 * Registers the restore on each of RESTORE_SIGNALS: every file in `originals` is written back, then `exit` is
 * called with 128 + the signal number.
 */
export function restoreOnSignals(
  originals: ReadonlyMap<string, string>,
  io: { readonly on: (signal: RestoreSignal, handler: () => void) => void; readonly write: (f: string, text: string) => void; readonly exit: (code: number) => void },
): void {
  for (const [signal, n] of Object.entries(RESTORE_SIGNALS) as Array<[RestoreSignal, number]>) {
    io.on(signal, () => {
      for (const [f, text] of originals) io.write(f, text);
      io.exit(128 + n);
    });
  }
}
