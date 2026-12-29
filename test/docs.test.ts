/**
 * The public documents: every relative link resolves (a heading anchor
 * included), every file and npm script a document names exists, every link into
 * GitHub names a public ViaFrei project, and no document names a project or a
 * host this repository does not publish.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO } from "./helpers.js";

// A project is named here only once a stranger can see it.
export const PUBLIC_PROJECTS = ["viafrei-database", "viafrei-mcp", "viafrei-api", "viafrei-web", "viafrei-translator", "viafrei-status"] as const;
/** Names and words a public document never carries: other projects, and where ViaFrei runs. */
export const NOT_PUBLIC = /viafrei-(?!database\b|mcp\b|api\b|web\b|translator\b|status\b|db\b)[a-z]+|mavrovde(?:\/|%2F)(?!viafrei-(?:database|mcp|api|web|translator|status)\b)[\w.-]+|\bviafrei#\d+|hetzner|contabo|hostinger|nürnberg|nuremberg|\badmin\.viafrei\.de/i;

const DOCS = ["README.md", "CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md", "CODE_OF_CONDUCT.md", ...readdirSync(join(REPO, "docs")).filter((n) => n.endsWith(".md")).map((n) => `docs/${n}`)];

/** GitHub's heading slug: lower case, punctuation dropped, spaces to hyphens. */
export function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^\p{L}\p{M}\p{N} -]/gu, "")
    .replace(/ /g, "-");
}

export function anchors(md: string): Set<string> {
  return new Set([...md.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1] ?? "")));
}

/** Every link target of a Markdown text, outside code: with or without a title, in HTML, and the definition of a reference. */
export function links(md: string): string[] {
  const text = md.replace(/```[^]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const forms = [/\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, /<[a-z]+\b[^>]*?\s(?:href|src)=["']([^"']+)["']/gi, /^ {0,3}\[[^\]]+\]:\s+<?([^\s>]+)/gm];
  return forms.flatMap((f) => [...text.matchAll(f)].map((m) => m[1] ?? ""));
}

/** The files a Markdown text names in backticks, outside a block of code; a name with a placeholder (NNNN) is none. */
export function namedFiles(md: string): string[] {
  const text = md.replace(/```[^]*?```/g, "");
  return [...text.matchAll(/`([\w.-]+\/[\w./-]*\w)\/?`/g)].map((m) => m[1] ?? "").filter((p) => !p.includes("NNNN"));
}

/** The scripts a command starts, in a block of code or between backticks (`bash x/y.sh --all`, `./x/y.sh`). */
export function startedFiles(md: string): string[] {
  const code = [...md.matchAll(/```[^]*?```|`[^`\n]+`/g)].map((m) => m[0]).join("\n");
  return [...code.matchAll(/(?:^|[\s`;|&(])(?:(?:bash|sh|node|python3)\s+(?:-\S+\s+)*(?:\.\/)?|\.\/)([\w.-]+\/[\w./-]*\w)/gm)].map((m) => m[1] ?? "");
}

const SCRIPTS = Object.keys((JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts);

/** The faults of one document: a relative link to nothing, a file or a script that does not exist, an anchor that is no heading, a link or a name that is not public. */
export function docFaults(name: string, md: string, exists: (p: string) => boolean, read: (p: string) => string): string[] {
  const faults: string[] = [];
  for (const l of links(md)) {
    if (/^https?:\/\//.test(l)) {
      const gh = /^https:\/\/github\.com\/mavrovde\/([\w.-]+)/.exec(l);
      if (gh !== null && !(PUBLIC_PROJECTS as readonly string[]).includes(gh[1] ?? "")) faults.push(`${name}: links ${l}, which is not a public project`);
      continue;
    }
    if (/^mailto:/.test(l)) continue;
    const [path = "", anchor] = l.split("#");
    const target = path === "" ? name : join(dirname(name), path);
    if (path !== "" && !exists(target)) {
      faults.push(`${name}: links ${l}, which does not exist`);
      continue;
    }
    if (anchor !== undefined && target.endsWith(".md") && !anchors(read(target)).has(decodeURIComponent(anchor))) faults.push(`${name}: links ${l}, and ${target} has no such heading`);
  }
  // A path counts as one of this repository when its first folder is.
  for (const f of [...namedFiles(md), ...startedFiles(md)]) if (exists(f.split("/")[0] ?? "") && !exists(f)) faults.push(`${name}: names ${f}, which does not exist`);
  for (const [, script = ""] of md.matchAll(/npm run ([\w:-]+)/g)) if (!SCRIPTS.includes(script)) faults.push(`${name}: names npm run ${script}, which is no script`);
  const bad = NOT_PUBLIC.exec(md);
  if (bad !== null) faults.push(`${name}: names '${bad[0]}', which is not public`);
  return faults;
}

describe("the public documents", () => {
  const read = (p: string): string => readFileSync(join(REPO, p), "utf8");
  const exists = (p: string): boolean => existsSync(join(REPO, p));

  it("reads every document it names (a check over nothing is not a pass)", () => {
    for (const d of DOCS) expect(exists(d), d).toBe(true);
    expect(DOCS.reduce((n, d) => n + links(read(d)).length, 0)).toBeGreaterThan(20);
  });

  it("every link resolves and every name is public", () => {
    expect(DOCS.flatMap((d) => docFaults(d, read(d), exists, read))).toEqual([]);
  });

  it("the projects table names exactly the public projects", () => {
    const readme = read("README.md");
    const at = readme.indexOf("\n## The ViaFrei projects\n");
    const table = readme.slice(at, readme.indexOf("\n## ", at + 1));
    const named = [...table.matchAll(/^\| (?:\[([\w-]+)\]|\*\*([\w-]+)\*\*)/gm)].map((m) => m[1] ?? m[2] ?? "");
    expect(named).toEqual(["viafrei-web", "viafrei-mcp", "viafrei-api", "viafrei-translator", "viafrei-database", "viafrei-status"]);
  });

  it("the check can say no", () => {
    const yes = (): boolean => true;
    const none = (): string => "# Only\n";
    expect(docFaults("README.md", "[x](missing.md)", () => false, none)).toEqual(["README.md: links missing.md, which does not exist"]);
    expect(docFaults("README.md", "[x](docs/a.md#nope)", yes, none)).toEqual(["README.md: links docs/a.md#nope, and docs/a.md has no such heading"]);
    expect(docFaults("README.md", "[x](https://github.com/mavrovde/another-project)", yes, none)).toEqual([
      "README.md: links https://github.com/mavrovde/another-project, which is not a public project",
      "README.md: names 'mavrovde/another-project', which is not public",
    ]);
    expect(docFaults("README.md", "`docs/none.md` and `docs/NNNN_x.sql`, `/ready`", (p) => p === "docs", none)).toEqual(["README.md: names docs/none.md, which does not exist"]);
    expect(docFaults("README.md", "run `npm run none` or `npm run test:db`", yes, none)).toEqual(["README.md: names npm run none, which is no script"]);
    expect(docFaults("README.md", "`bash docs/none.sh --all`", (p) => p === "docs", none)).toEqual(["README.md: names docs/none.sh, which does not exist"]);
    for (const l of ['[x](missing.md "a title")', '<a href="missing.md">x</a>', "[x]: missing.md"]) expect(docFaults("README.md", l, () => false, none), l).toEqual(["README.md: links missing.md, which does not exist"]);
    expect(docFaults("README.md", "see mavrovde/another#1", yes, none)).toEqual(["README.md: names 'mavrovde/another', which is not public"]);
    expect(docFaults("README.md", "see viafrei#1", yes, none)).toEqual(["README.md: names 'viafrei#1', which is not public"]);
    expect(slug("⚖️ Data")).toBe("\uFE0F-data");
    expect(docFaults("README.md", "runs on hetzner", yes, none)).toEqual(["README.md: names 'hetzner', which is not public"]);
    expect(docFaults("README.md", "see viafrei-ingest", yes, none)).toEqual(["README.md: names 'viafrei-ingest', which is not public"]);
    expect(docFaults("README.md", "see viafrei-example", yes, none)).toEqual(["README.md: names 'viafrei-example', which is not public"]);
    expect(docFaults("README.md", "[x](#only) [y](docs/a.md#only) viafrei-db lint", yes, none)).toEqual([]);
  });
});
