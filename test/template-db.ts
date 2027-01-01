/**
 * One migration from empty per test run, not one per file: a TEMPLATE database next to TEST_DATABASE_URL's, migrated to
 * head through the service, of which every suite's own database (DomainDb.make) is a copy. 117 of the 128 database test
 * files migrated a database of their own from empty, most of the 40 minutes the four coverage shards spent in database
 * tests (run 51077572672, 2026-12-22); no assertion of theirs needs that. The migration from empty itself is the subject
 * of the files that make their own database (migrate, migrate-ledger, migrate-lock, cutover, consumer, role-limits, ...).
 *
 * The template's name carries a hash of db/ and src/, so a changed migration or service never meets an old template, and
 * the UTC day, for a migration makes the day partitions of its own day: a copy of yesterday's template has a day too many.
 * Templates of another name are dropped when a new one is made. It is finished by a rename, so a run that was killed
 * halfway leaves a name nobody copies. VF_DB_TEMPLATE=0 migrates every database from empty, as before: the mutation
 * run sets it, since each mutant changes the tree and would pay a template of its own.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import pg from "pg";
import { endPool } from "../scripts/end-pool.js";
import { loadConfig } from "../src/config.js";
import { utcDay } from "../src/retain.js";
import { DatabaseService } from "../src/service.js";
import { REPO } from "./helpers.js";

/** Only databases of this name are ever dropped here. */
const PREFIX = "test_vfdb_tpl_";
/** Any number, the same for every run on the server: two runs make one template, not two. */
const LOCK = 4_160_417;

/** A hash of every file under `dirs` (name and bytes), in the order of the names. */
export function treeKey(root: string, dirs: readonly string[]): string {
  const h = createHash("sha256");
  for (const d of dirs) {
    const files = readdirSync(join(root, d), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort();
    for (const f of files) h.update(relative(root, f)).update("\0").update(createHash("sha256").update(readFileSync(f)).digest());
  }
  return h.digest("hex").slice(0, 16);
}

let key: string | undefined;

/** The template's name for a tree and a UTC day. */
export const templateName = (tree: string, day: string): string => `${PREFIX}${tree}_${day.replaceAll("-", "")}`;

/** The name of the finished template of this tree and day, made first if the server has none; null with VF_DB_TEMPLATE=0. */
export async function templateDb(url: string, day: string = utcDay(new Date())): Promise<string | null> {
  if (process.env["VF_DB_TEMPLATE"] === "0") return null;
  key ??= treeKey(REPO, ["db", "src"]);
  const name = templateName(key, day);
  const making = `${name}_making`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query("select pg_advisory_lock($1)", [LOCK]);
    const held = (await admin.query<{ d: string }>("select datname as d from pg_database where starts_with(datname, $1)", [PREFIX])).rows.map((r) => r.d);
    if (held.includes(name)) return name;
    for (const d of held) {
      await admin.query(`alter database ${d} is_template false`);
      await admin.query(`drop database ${d} with (force)`);
    }
    await admin.query(`create database ${making}`);
    const own = new URL(url);
    own.pathname = `/${making}`;
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: own.toString(), DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log });
    try {
      const run = await svc.migrate("cli");
      if (!run.ok) throw new Error(`the template database did not migrate to head:\n${run.lines.slice(-15).join("\n")}`);
    } finally {
      await endPool(svc.pool, () => svc.close());
    }
    await admin.query(`alter database ${making} rename to ${name}`);
    // nobody connects to it again, so a copy never waits for a session
    await admin.query(`alter database ${name} is_template true allow_connections false`);
    return name;
  } finally {
    await admin.end();
  }
}
