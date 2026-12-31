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
  "api -X PATCH repos/o/r/pulls/7 -f state=closed") echo closed >> "$LOG"; [[ $CLOSING != error ]] ;;
  "api -X PATCH repos/o/r/pulls/7 -f state=open --jq .state") echo open >> "$LOG"; (( $(grep -c open "$LOG") > FAILS )) || { echo "HTTP 502" >&2; exit 1; }; echo open ;;
  *) echo "unexpected gh $*" >&2; exit 9 ;;
esac
`,
);
chmodSync(join(bin, "gh"), 0o755);

function reopen(o: { branch?: string; open?: string; fails?: number; closing?: string } = {}): { code: number | null; out: string; done: string[] } {
  const log = join(dir, "log");
  rmSync(log, { force: true });
  const r = spawnSync("bash", [join(REPO, "scripts", "reopen-release-pr.sh"), o.branch ?? BRANCH], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, GH_REPO: "o/r", LOG: log, OPEN: o.open ?? "7\\n", FAILS: String(o.fails ?? 0), REOPEN_PAUSE_S: "0", CLOSING: o.closing ?? "" },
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
  it("opens it again when GitHub closed it and answered with an error", () => {
    expect(reopen({ closing: "error" })).toMatchObject({ code: 0, done: ["closed", "open"] });
  });
  it("touches nothing without exactly one open pull request of a release branch", () => {
    for (const o of [{ open: "" }, { open: "7\\n8\\n" }, { branch: "main" }, { branch: "" }]) expect(reopen(o), JSON.stringify(o)).toMatchObject({ code: 2, done: [] });
  });
});

describe("the approval step of release-please.yml", () => {
  // its own shell text, with both scripts, behind a gh whose list of runs is broken or empty
  const yml = readFileSync(join(REPO, ".github", "workflows", "release-please.yml"), "utf8");
  const from = yml.indexOf("          rc=0; scripts/approve-release-runs.sh");
  const end = '          exit "$rc"\n';
  const step = yml.slice(from, yml.indexOf(end, from) + end.length).replace(/^ {10}/gmu, "");
  const there = join(dir, "step");
  mkdirSync(there);
  writeFileSync(
    join(there, "gh"),
    `#!/usr/bin/env bash
case "$*" in
  *"/branches/"*) [[ $BROKEN != branch ]] || exit 1; echo ${"a".repeat(40)} ;;
  *"/actions/runs?"*)
    [[ $BROKEN != list ]] || { echo "HTTP 502" >&2; exit 1; }
    [[ $BROKEN != none ]] || { echo '{"workflow_runs":[]}'; exit; }
    echo "$RUNS" ;;
  *"/approve") [[ $BROKEN != approval ]] || { echo "HTTP 502" >&2; exit 1; } ;;
  *"/pulls?"*) echo 7 ;;
  *"state=closed") echo closed >> "$LOG" ;;
  *"state=open --jq .state") echo open >> "$LOG"; echo open ;;
  *) exit 9 ;;
esac
`,
  );
  chmodSync(join(there, "gh"), 0o755);
  const listed = ["CI", "Security"].map((name, id) => ({ id, name, conclusion: "action_required", head_branch: BRANCH, head_repository: { full_name: "o/r" }, actor: { login: "github-actions[bot]" } }));
  const run = (broken: string): { code: number | null; done: string } => {
    const log = join(there, "log");
    rmSync(log, { force: true });
    const env = { ...process.env, PATH: `${there}:${process.env["PATH"] ?? ""}`, GH_REPO: "o/r", BRANCH, branch: BRANCH, BROKEN: broken, RUNS: JSON.stringify({ workflow_runs: listed }), LOG: log, APPROVE_WAIT_S: "0", REOPEN_PAUSE_S: "0" };
    const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step], { cwd: REPO, encoding: "utf8", env });
    return { code: r.status, done: existsSync(log) ? readFileSync(log, "utf8") : "" };
  };
  it("opens the pull request anew when GitHub lists no run, once, and is red when none comes", () => {
    expect(run("none")).toEqual({ code: 3, done: "closed\nopen\n" });
  });
  it("closes nothing when GitHub does not answer: the list, the approval, the branch", () => {
    for (const broken of ["list", "approval", "branch"]) expect(run(broken), broken).toEqual({ code: 1, done: "" });
    expect(run("")).toEqual({ code: 0, done: "" });
  });
});
