/**
 * tsx scripts/next-costs.ts FILE...: prints the next scripts/mutant-costs.tsv, this commit's with the seconds the shards
 * measured (`--costs-out` of scripts/mutate.ts, a file a shard), all counted on the middle runner (nextCosts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MUTANTS } from "./mutants.js";
import { formatCosts, nextCosts, parseCosts } from "./mutate-run.js";

const read = (f: string): Map<string, number> => parseCosts(readFileSync(f, "utf8"));
const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: next-costs.ts FILE...");
  process.exit(2);
}
process.stdout.write(formatCosts(nextCosts(read(join(import.meta.dirname, "mutant-costs.tsv")), files.map(read), new Set(MUTANTS.map((m) => m.name)))));
