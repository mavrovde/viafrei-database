/** scripts/reopen-release-pr.sh behind a gh stub: it closes and opens the one release pull request, and never leaves it closed in silence. */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPO } from "./helpers.js";

const BRANCH = "release-please--branches--main";
const dir = mkdtempSync(join(tmpdir(), "vf-reopen-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const bin = join(dir, "bin");
mkdirSync(bin);
// The open pull requests of the branch; every change is recorded, and the first FAILS tries to open it are refused.
writeFileSync(
  join(bin, "gh"),
  `#!/usr/bin/env bash
case "$*" in
  "api repos/o/r/pulls?state=open&head=o:${BRANCH}&per_page=100 --jq .[].number") printf '%b' "$OPEN" ;;
  "api -X PATCH repos/o/r/pulls/7 -f state=closed") echo closed >> "$LOG" ;;
  "api -X PATCH repos/o/r/pulls/7 -f state=open --jq .state") echo open >> "$LOG"; (( $(grep -c open "$LOG") > FAILS )) || { echo "HTTP 502" >&2; exit 1; }; echo open ;;
  *) echo "unexpected gh $*" >&2; exit 9 ;;
esac
`,
);
chmodSync(join(bin, "gh"), 0o755);

function reopen(o: { branch?: string; open?: string; fails?: number } = {}): { code: number | null; out: string; done: string[] } {
  const log = join(dir, "log");
  rmSync(log, { force: true });
  const r = spawnSync("bash", [join(REPO, "scripts", "reopen-release-pr.sh"), o.branch ?? BRANCH], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, GH_REPO: "o/r", LOG: log, OPEN: o.open ?? "7\\n", FAILS: String(o.fails ?? 0), REOPEN_PAUSE_S: "0" },
  });
  return { code: r.status, out: r.stdout + r.stderr, done: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

describe("reopen-release-pr.sh", () => {
  it("closes the pull request and opens it again", () => {
    expect(reopen()).toMatchObject({ code: 0, done: ["closed", "open"] });
  });
  it("opens it again when GitHub refuses at first, and is red when it stays closed", () => {
    expect(reopen({ fails: 3 })).toMatchObject({ code: 0, done: ["closed", "open", "open", "open", "open"] });
    const r = reopen({ fails: 9 });
    expect(r.code).toBe(1);
    expect(r.out).toContain("::error::pull request 7 of");
  });
  it("touches nothing without exactly one open pull request of a release branch", () => {
    for (const o of [{ open: "" }, { open: "7\\n8\\n" }, { branch: "main" }, { branch: "" }]) expect(reopen(o), JSON.stringify(o)).toMatchObject({ code: 2, done: [] });
  });
});
