/**
 * Writes test/families/afir-ingestor-licences.json: the licence block of every AFIR source config of a
 * viafrei-ingestor checkout (sources/charging/**\/afir_*.yaml), the text 0404's register rows must carry word for
 * word. The ingestor's configs are the source of truth; this file is their copy at a named commit, so the database's
 * test runs without the other repository. Offer pages stay out: a config names them as secrets only.
 *
 *   node --import tsx scripts/afir-ingestor-licences.ts <viafrei-ingestor checkout>
 *
 * The checkout must resolve (symbolic links followed) inside AFIR_INGESTOR_BASE, by default the directory that holds
 * this repository, and hold sources/charging; git is run as a fixed absolute binary, without a shell.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, sep } from "node:path";

export type AfirLicence = { id: string; status: string; licence_id: string; label: string; attribution: string; display: "show" | "held" };

/** A YAML scalar as the configs write it: plain, or double-quoted with \" and \\ escapes. */
function scalar(v: string): string {
  const t = v.trim();
  if (!t.startsWith('"')) return t;
  return JSON.parse(t) as string;
}

/** One config's id, status and licence block; the block's keys are two-space indented under `licence:`. */
export function parseConfig(text: string): AfirLicence {
  const top = (k: string): string => {
    const m = new RegExp(`^${k}: (.*)$`, "m").exec(text);
    if (m?.[1] === undefined) throw new Error(`no ${k}`);
    return scalar(m[1]);
  };
  const after = text.split(/^licence:\n/m)[1];
  if (after === undefined) throw new Error("no licence block");
  const block = after.split(/^\S/m)[0] ?? "";
  const sub = (k: string): string | undefined => {
    const m = new RegExp(`^  ${k}: (.*)$`, "m").exec(block);
    return m?.[1] === undefined ? undefined : scalar(m[1]);
  };
  const need = (k: string): string => {
    const v = sub(k);
    if (v === undefined) throw new Error(`no licence.${k}`);
    return v;
  };
  const display = sub("display") ?? "show";
  if (display !== "show" && display !== "held") throw new Error(`licence.display ${display}`);
  return { id: top("id"), status: top("status"), licence_id: need("id"), label: need("label"), attribution: need("attribution"), display };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return walk(p);
    return /^afir_.*\.yaml$/.test(n) ? [p] : [];
  });
}

/** Where git may be: a fixed absolute binary, never a lookup on PATH. */
export const GIT_BINARIES: readonly string[] = ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];

/** The only PATH git runs with, as scripts/mutate.ts does: system directories, never the caller's. */
export const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter);

/**
 * The checkout's real path, refused unless it lies strictly inside `base` (both resolved, so `..` and symbolic links
 * cannot leave it) and holds sources/charging.
 */
export function checkoutRoot(arg: string, base: string): string {
  const b = realpathSync(base);
  if (!existsSync(arg)) throw new Error(`no such checkout: ${arg}`);
  const root = realpathSync(arg);
  if (!root.startsWith(b + sep)) throw new Error(`the checkout ${root} is not inside ${b} (AFIR_INGESTOR_BASE)`);
  if (!statSync(root).isDirectory() || !existsSync(join(root, "sources", "charging"))) throw new Error(`${root} holds no sources/charging`);
  return root;
}

/**
 * The checkout's short commit: git by its absolute path, run in the checkout (`cwd`, no path argument) with the fixed
 * system PATH, `--` ending the revisions.
 */
export function commitOf(root: string, binaries: readonly string[] = GIT_BINARIES): string {
  const git = binaries.find((b) => existsSync(b));
  if (git === undefined) throw new Error(`no git among ${binaries.join(", ")}`);
  return execFileSync(git, ["rev-parse", "--short", "--verify", "HEAD^{commit}", "--"], {
    cwd: root,
    encoding: "utf8",
    shell: false,
    env: { PATH: SYSTEM_PATH },
  }).trim();
}

if (process.argv[1]?.endsWith("afir-ingestor-licences.ts") === true) {
  const arg = process.argv[2];
  if (arg === undefined) throw new Error("usage: afir-ingestor-licences.ts <viafrei-ingestor checkout>");
  const root = checkoutRoot(arg, process.env["AFIR_INGESTOR_BASE"] ?? dirname(join(import.meta.dirname, "..")));
  const commit = commitOf(root);
  const rows = walk(join(root, "sources", "charging"))
    .map((f) => parseConfig(readFileSync(f, "utf8")))
    .sort((a, b) => a.id.localeCompare(b.id));
  const out = { generated_by: "scripts/afir-ingestor-licences.ts", ingestor_commit: commit, sources: rows };
  writeFileSync(join(import.meta.dirname, "..", "test", "families", "afir-ingestor-licences.json"), `${JSON.stringify(out, null, 2)}\n`);
  process.stdout.write(`${String(rows.length)} AFIR configs from viafrei-ingestor ${commit}\n`);
}
