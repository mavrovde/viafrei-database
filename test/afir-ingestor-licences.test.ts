// The generator's guards (Sonar, viafrei-database#225): the checkout is resolved inside an allowed base, and git runs
// as a fixed absolute binary with no shell and `--` ending its revisions.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkoutRoot, commitOf, GIT_BINARIES, SYSTEM_PATH } from "../scripts/afir-ingestor-licences.js";

function world(): { base: string; good: string; outside: string } {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "afir-lic-")));
  const base = join(top, "base");
  const good = join(base, "ingestor");
  const outside = join(top, "outside");
  for (const d of [join(good, "sources", "charging"), join(outside, "sources", "charging"), join(base, "bare")]) mkdirSync(d, { recursive: true });
  symlinkSync(outside, join(base, "link-out"));
  symlinkSync(good, join(base, "link-in"));
  return { base, good, outside };
}

describe("checkoutRoot: a checkout inside the allowed base, with sources/charging", () => {
  it("returns the real path of one inside, through a link that stays inside", () => {
    const w = world();
    expect(checkoutRoot(w.good, w.base)).toBe(w.good);
    expect(checkoutRoot(join(w.base, "link-in"), w.base)).toBe(w.good);
  });

  it.each([
    ["outside the base", (w: ReturnType<typeof world>) => w.outside, /is not inside/],
    ["a `..` out of it", (w: ReturnType<typeof world>) => join(w.base, "..", "outside"), /is not inside/],
    ["a link leading out", (w: ReturnType<typeof world>) => join(w.base, "link-out"), /is not inside/],
    ["the base itself", (w: ReturnType<typeof world>) => w.base, /is not inside/],
    ["no sources/charging", (w: ReturnType<typeof world>) => join(w.base, "bare"), /holds no sources\/charging/],
    ["a path that does not exist", (w: ReturnType<typeof world>) => join(w.base, "nope"), /no such checkout/],
    ["an option-like argument", () => "--upload-pack=x", /no such checkout/],
  ])("refuses %s", (_what, path, err) => {
    const w = world();
    expect(() => checkoutRoot(path(w), w.base)).toThrow(err);
  });
});

describe("commitOf: git by a fixed absolute path", () => {
  it("lists only absolute binaries, and refuses when none exists", () => {
    expect(GIT_BINARIES.every((b) => b.startsWith("/"))).toBe(true);
    expect(() => commitOf("/", ["/nonexistent/git"])).toThrow(/no git among/);
  });

  it("runs git with the system PATH only, never the caller's", () => {
    expect(SYSTEM_PATH.split(delimiter)).toEqual(["/usr/bin", "/bin", "/usr/sbin", "/sbin"]);
  });

  it("reads the checkout's short commit", () => {
    const git = GIT_BINARIES.find((b) => { try { return execFileSync(b, ["--version"]).length > 0; } catch { return false; } });
    if (git === undefined) return;
    const w = world();
    const g = (...a: string[]) => execFileSync(git, ["-C", w.good, ...a], { encoding: "utf8" }).trim();
    g("init", "-q");
    writeFileSync(join(w.good, "f"), "x");
    g("add", "f");
    g("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "x");
    expect(commitOf(w.good)).toBe(g("rev-parse", "--short", "HEAD"));
  });
});
