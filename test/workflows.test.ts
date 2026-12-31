/**
 * The release rules, read off the workflow files themselves: an image is
 * published for a confirmed release only, with the pins and the permissions
 * the release was reviewed with. Text-based on purpose: no YAML library, and
 * every assertion names the line it depends on.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { badgeFault, badgeLines, readTotals } from "../scripts/coverage-summary.js";
import { PARALLEL } from "../scripts/mutant-scope.js";
import { REPO } from "./helpers.js";

const WF = join(REPO, ".github", "workflows");
const release = readFileSync(join(WF, "release.yml"), "utf8");
const mutation = readFileSync(join(WF, "mutation.yml"), "utf8");
const releasePlease = readFileSync(join(WF, "release-please.yml"), "utf8");
const workflows = readdirSync(WF).filter((n) => n.endsWith(".yml") || n.endsWith(".yaml"));

/** The text of one job: from `  <id>:` to the next job or the end. */
function job(text: string, id: string): string {
  const jobs = text.slice(text.indexOf("\njobs:\n"));
  const start = jobs.indexOf(`\n  ${id}:\n`);
  if (start < 0) throw new Error(`no job '${id}'`);
  const rest = jobs.slice(start + 1);
  const next = /\n {2}[a-z][\w-]*:\n/.exec(rest.slice(1));
  return next === null ? rest : rest.slice(0, next.index + 1);
}

/** A job's `permissions:` block as "key: value" lines. */
function permissions(jobText: string): string[] {
  const m = /\n {4}permissions:\n((?: {6}[\w-]+: \w+.*\n)+)/.exec(jobText);
  if (m?.[1] === undefined) throw new Error("no permissions block");
  return m[1]
    .trimEnd()
    .split("\n")
    .map((l) => l.replace(/#.*$/, "").trim());
}

/** A job's `if:` expression, `${{ }}` and a folded `>-` block undone; "" when the job has none. */
export function jobIf(text: string, id: string): string {
  const m = /\n {4}if: (>-\n(?: {6}.*\n)+|.*\n)/.exec(job(text, id));
  if (m?.[1] === undefined) return "";
  const raw = m[1].startsWith(">-") ? m[1].slice(3).split("\n").map((l) => l.trim()).filter((l) => l !== "").join(" ") : m[1].trim();
  return raw.replace(/^\$\{\{\s*([^]*?)\s*\}\}$/, "$1");
}

/** A value an `if:` expression computes with: a string, a boolean, a number, or null. */
export type IfValue = string | boolean | number | null;

/**
 * Evaluates an Actions `if:` expression the way a runner does: string and
 * number literals, true, false and null, the context names in `ctx` (a missing one
 * throws), `cancelled()` (false: the run goes on), `!`, `==`, `!=`, `&&`, `||`
 * and parentheses, with Actions' precedence (`!` binds tighter than `==`,
 * which binds tighter than `&&`, then `||`); any other token throws. Strings
 * compare ignoring case; values of different types compare as numbers (null,
 * false and '' are 0, true is 1, a non-numeric string NaN). '', 0, NaN, false
 * and null are false. An unset variable is '', an input a run does not carry null.
 */
export function evalIf(expr: string, ctx: Record<string, IfValue>): boolean {
  const tokens = expr.match(/'[^']*'|==|!=|&&|\|\||!|\(|\)|cancelled\(\)|[a-z][\w.-]*|\d+(?:\.\d+)?|\S/g) ?? [];
  let i = 0;
  const truthy = (v: IfValue): boolean => v !== "" && v !== false && v !== null && v !== 0 && !Number.isNaN(v);
  const num = (v: IfValue): number => {
    if (v === null) return 0;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "number") return v;
    return v.trim() === "" ? 0 : Number(v.trim());
  };
  const equal = (a: IfValue, b: IfValue): boolean => {
    if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
    if (a === null || b === null || typeof a !== typeof b) return num(a) === num(b);
    return a === b;
  };
  const primary = (): IfValue => {
    const t = tokens[i++] ?? "";
    if (t === "(") {
      const v = or();
      if (tokens[i++] !== ")") throw new Error(`unbalanced ( in ${expr}`);
      return v;
    }
    if (t.startsWith("'")) return t.slice(1, -1);
    if (t === "true" || t === "false") return t === "true";
    if (t === "null") return null;
    if (/^\d/.test(t)) return Number(t);
    if (t === "cancelled()") return false;
    if (/^[a-z][\w.-]*$/.test(t)) {
      const v = ctx[t];
      if (v === undefined) throw new Error(`unknown name ${t} in ${expr}`);
      return v;
    }
    throw new Error(`unexpected token '${t}' in ${expr}`);
  };
  const unary = (): IfValue => {
    if (tokens[i] !== "!") return primary();
    i++;
    return !truthy(unary());
  };
  const cmp = (): IfValue => {
    const a = unary();
    const op = tokens[i];
    if (op !== "==" && op !== "!=") return a;
    i++;
    const b = unary();
    return equal(a, b) === (op === "==");
  };
  const and = (): IfValue => {
    let v = cmp();
    while (tokens[i] === "&&") {
      i++;
      const r = cmp();
      v = truthy(v) ? r : v;
    }
    return v;
  };
  const or = (): IfValue => {
    let v = and();
    while (tokens[i] === "||") {
      i++;
      const r = and();
      v = truthy(v) ? v : r;
    }
    return v;
  };
  const v = or();
  if (i !== tokens.length) throw new Error(`trailing tokens in ${expr}`);
  return truthy(v);
}

/** publish's whole if: the gate succeeded, and may not be skipped. */
export const PUBLISH_IF = "!cancelled() && needs.gate.result == 'success' && needs.gate.outputs.publish == 'true'";
/** A release run where everything passed. */
export const PUBLISH_CTX: Record<string, IfValue> = {
  "needs.gate.result": "success",
  "needs.gate.outputs.publish": "true",
};

const env = (name: string): string => {
  const m = new RegExp(`\\n {2}${name}: (.+)\\n`).exec(release);
  if (m?.[1] === undefined) throw new Error(`no workflow env ${name}`);
  return m[1];
};

describe("an image only for a confirmed release", () => {
  it("there is no workflow publishing an image for a branch or a commit", () => {
    expect(existsSync(join(WF, "image.yml"))).toBe(false);
    for (const n of workflows.filter((w) => w !== "release.yml")) {
      const t = readFileSync(join(WF, n), "utf8");
      expect(t, n).not.toMatch(/packages: write/);
      expect(t, n).not.toMatch(/push: true/);
      expect(t, n).not.toMatch(/ghcr\.io\/mavrovde/);
    }
  });

  it("runs on a tag push or started on a tag (workflow_dispatch, no inputs), and nothing else", () => {
    const on = /\non:\n([^]*?)\n(?=[a-z])/.exec(release)?.[1] ?? "";
    expect([...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1])).toEqual(["push", "workflow_dispatch"]);
    expect(on.startsWith('  push:\n    tags: ["v*"]\n')).toBe(true);
    expect(on).toMatch(/\n {2}workflow_dispatch:\n$/);
    expect(release).not.toMatch(/branches:|pull_request|schedule:|workflow_run|workflow_call|inputs\./);
  });

  it("publishes only for vX.Y.Z with no suffix", () => {
    const m = /if \[\[ ! \$TAG =~ (\S+) \]\]; then/.exec(job(release, "gate"));
    expect(m?.[1]).toBe("^v([0-9]+)\\.([0-9]+)\\.([0-9]+)$");
    const re = new RegExp(m?.[1] ?? "$^");
    for (const t of ["v0.1.0", "v1.2.3", "v10.20.30"]) expect(re.test(t), t).toBe(true);
    for (const t of ["v1.2.3-rc.1", "v1.2.3rc1", "v1.2", "1.2.3", "v1.2.3.4", "v1.2.3+build", "release-1.2.3"]) expect(re.test(t), t).toBe(false);
    expect(job(release, "gate")).toContain('echo "publish=false" >> "$GITHUB_OUTPUT"\n            exit 0');
  });

  it("checks the tag is annotated, equals package.json and is on main, and that CI passed on it", () => {
    const gate = job(release, "gate");
    expect(gate).toContain('[[ $(gh api "repos/$GH_REPO/git/ref/tags/$TAG" --jq .object.type) == tag ]]');
    expect(gate).toContain("pkg=$(jq -r .version package.json)");
    expect(gate).toContain('[[ $pkg == "$version" ]]');
    expect(gate).toContain('git merge-base --is-ancestor "$TAG^{commit}" origin/main');
    expect(gate).toContain('node scripts/ci-gate.ts "$SHA" "$GH_REPO" < "$RUNNER_TEMP/runs.json"\n          scripts/jobs-passed.sh "$SHA"\n');
  });

  it("publishes nothing unless the gate said so, and verifies only what it published", () => {
    expect(job(release, "publish")).toContain("\n    needs: gate\n");
    expect(jobIf(release, "publish")).toBe(PUBLISH_IF);
    expect(job(release, "verify")).toContain("\n    needs: [gate, publish]\n    if: ${{ !cancelled() && needs.publish.result == 'success' }}\n");
    expect(job(release, "tag")).toContain("\n    needs: [gate, publish, verify]\n    if: ${{ !cancelled() && needs.publish.result == 'success' && needs.verify.result == 'success' }}\n");
    // nothing publishes unless the gate said so, whatever the other jobs concluded
    expect(evalIf(jobIf(release, "publish"), PUBLISH_CTX)).toBe(true);
    for (const r of ["success", "skipped", "failure"]) expect(evalIf(jobIf(release, "publish"), { ...PUBLISH_CTX, "needs.gate.outputs.publish": "false", "needs.gate.result": r }), r).toBe(false);
  });

  it("judges no mutant: that is the night's, whose shards judge the whole list or what a repeat left open", () => {
    expect(release).not.toMatch(/mutation\.yml|npm run mutate|mutant-scope/);
    expect(mutantsFaults(mutation)).toEqual([]);
    const plant = (from: string | RegExp, to: string): string[] => {
      const u = mutation.replace(from, to);
      expect(u, String(from)).not.toBe(mutation);
      return mutantsFaults(u);
    };
    expect(plant('--from "$RUNNER_TEMP/mutant-selection.txt" --shard', "--only lint --shard")).toEqual(["a shard does not run its whole slice of the selection"]);
    expect(plant('"$SHARD/$COUNT"', '"$SHARD/13"')).toEqual(["a shard does not run its whole slice of the selection"]);
    expect(plant("        shard: ${{ fromJSON(needs.plan.outputs.shards) }}\n", "        shard: [1, 2, 3]\n")).toEqual(["the matrix is not the plan's shards, as many at a time as the plan counts on"]);
    expect(plant("max-parallel: 16\n", "max-parallel: 20\n")).toEqual(["the matrix is not the plan's shards, as many at a time as the plan counts on"]);
    expect(plant("    if: needs.plan.outputs.count != '0'\n    runs-on", "    if: false\n    runs-on")).toEqual(["the shards do not run on every plan with a mutant"]);
    expect(plant("    if: ${{ always() }}\n", "")).toEqual(["the fan-in does not always run after the plan and the shards"]);
    expect(plant("    needs: [plan, shards]\n", "    needs: plan\n")).toEqual(["the fan-in does not always run after the plan and the shards"]);
    expect(plant(/(\n {2}shards:\n[^]*?\n {4}timeout-minutes: 15\n)/, "$1    continue-on-error: true\n")).toEqual(["the mutation check may fail without failing the night"]);
    expect(plant('--base "$FROM" --killed "$RUNNER_TEMP/killed"', '--base "$FROM"')).toEqual(["a repeat is not told what was killed"]);
    // Only the night calls it.
    expect([...(/\non:\n([^]*?)\n(?=[a-z])/.exec(mutation)?.[1] ?? "").matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1])).toEqual(["workflow_call"]);
    for (const n of workflows.filter((w) => w !== "mutation.yml")) expect(readFileSync(join(WF, n), "utf8"), n).not.toContain("npm run mutate");
    for (const n of workflows.filter((w) => w !== "mutation-nightly.yml")) expect(readFileSync(join(WF, n), "utf8"), n).not.toContain("uses: ./.github/workflows/mutation.yml");
  });

  it("the names killed in the shards and in the night before are the whole list, or the check is red", () => {
    const script = stepScript(mutation, "check", "Every mutant of the list was killed, in this run or in the one it repeats");
    const passes = (files: Readonly<Record<string, string>>, TOTAL: string): boolean => {
      const dir = mkdtempSync(join(tmpdir(), "vf-killed-"));
      execFileSync("mkdir", [join(dir, "killed")]);
      for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, "killed", f), t);
      return spawnSync("bash", ["-eo", "pipefail", "-c", script], { cwd: dir, env: { PATH: process.env["PATH"] ?? "", TOTAL, GITHUB_STEP_SUMMARY: join(dir, "s") } }).status === 0;
    };
    const shards = { "mutant-killed-1.txt": "a: x\nb\n", "mutant-killed-2.txt": "c\n" };
    expect(passes({ ...shards, "mutant-killed-before.txt": "" }, "3")).toBe(true);
    expect(passes({ ...shards, "mutant-killed-before.txt": "d\nb\n" }, "4")).toBe(true);
    expect(passes({ "mutant-killed-before.txt": "a\nb\n" }, "2")).toBe(true);
    for (const [t, why] of [["4", "one missing"], ["2", "one too many"], ["", "no total"], ["0", "an empty list"]] as const) expect(passes({ ...shards, "mutant-killed-before.txt": "" }, t), why).toBe(false);
    expect(passes({}, "3"), "no list at all").toBe(false);
  });

  it("the Mutation check is green only on green shards, or on a plan that counted none", () => {
    const script = stepScript(mutation, "check", "Every needed job passed");
    const passes = (PLAN: string, SHARDS: string, COUNT: string): boolean => runStep(script, { PLAN, SHARDS, COUNT }) === 0;
    expect(passes("success", "success", "9")).toBe(true);
    expect(passes("success", "skipped", "0")).toBe(true);
    for (const [p, sh, c] of [["success", "skipped", "9"], ["success", "skipped", ""], ["success", "failure", "9"], ["success", "cancelled", "9"], ["failure", "skipped", ""], ["failure", "skipped", "0"], ["cancelled", "skipped", "0"], ["skipped", "skipped", "0"]] as const) expect(passes(p, sh, c), `${p} ${sh} ${c}`).toBe(false);
  });

  it("verifies the attestation and smokes the digest in the verify job, which the tag job waits for", () => {
    expect(verifyFaults(release)).toEqual([]);
  });

  it("a planted removal of the attestation check, the smoke or the wait goes red", () => {
    expect(verifyFaults(release.replace(/ {6}- name: gh attestation verify\n[^]*?--source-digest "\$COMMIT"\n/, ""))).toEqual(["verify does not run gh attestation verify on the digest"]);
    expect(verifyFaults(release.replace(' --source-digest "$COMMIT"', ""))).toEqual(["verify does not run gh attestation verify on the digest"]);
    expect(verifyFaults(release.replace('--source-ref "$GITHUB_REF"', '--source-ref "refs/heads/main"'))).toEqual(["verify does not run gh attestation verify on the digest"]);
    expect(verifyFaults(release.replace(" --signer-workflow mavrovde/viafrei-database/.github/workflows/release.yml", ""))).toEqual(["verify does not run gh attestation verify on the digest"]);
    expect(verifyFaults(release.replace(/ {6}- name: cosign verify-attestation[^\n]*\n[^]*?> \/dev\/null\n/, ""))).toEqual(["verify does not check the SBOM attestation"]);
    expect(verifyFaults(release.replace(/ {6}- name: Smoke the published digest[^\n]*\n[^]*?scripts\/image-smoke\.sh\n/, ""))).toEqual(["verify does not smoke the published digest"]);
    expect(verifyFaults(release.replace("\n    needs: [gate, publish, verify]\n", "\n    needs: [gate, publish]\n"))).toEqual(["the tag job does not wait for verify"]);
  });

  it("pushes by digest only; a tag is created after sign, attest and verify, never before", () => {
    const p = job(release, "publish");
    const push = p.slice(p.indexOf("      - id: build\n"));
    expect(push).toContain("outputs: type=image,name=${{ env.IMAGE }},push-by-digest=true,name-canonical=true,push=true\n");
    // The one tags: line in publish is the local check build's, which is loaded and never pushed.
    expect([...p.matchAll(/\n {10}tags: (.*)\n/g)].map((m) => m[1])).toEqual(["viafrei-database:release-check"]);
    expect(p).not.toMatch(/push: true|:latest|imagetools create/);
    expect(p.indexOf("cosign sign")).toBeGreaterThan(p.indexOf("      - id: build\n"));
    // Only the tag job names a tag on the registry, and it does so from the verified digest.
    for (const id of ["gate", "publish", "verify"]) expect(job(release, id), id).not.toMatch(/imagetools create|\$IMAGE:latest|\$IMAGE:\$MINOR/);
    const t = job(release, "tag");
    expect(t).toContain('docker buildx imagetools create "${args[@]}" "$IMAGE@$DIGEST"');
    expect(t).toContain("DIGEST: ${{ needs.publish.outputs.digest }}");
    expect(t).toContain('[[ $got == "$DIGEST" ]]');
    expect(t.indexOf('scripts/ghcr-not-released.sh "$IMAGE" "$VERSION"')).toBeLessThan(t.indexOf("imagetools create"));
    // The release page is published after the tag job, and nothing follows it.
    expect(jobNamesById(release)).toEqual(["gate", "publish", "verify", "tag", "release-page"]);
    expect(job(release, "release-page")).toContain("\n    needs: [gate, publish, tag]\n    if: ${{ !cancelled() && needs.publish.result == 'success' && needs.tag.result == 'success' }}\n");
  });

  it("checks the image's version and schema head, never re-tags, builds linux/amd64 alone, signs and attests", () => {
    const p = job(release, "publish");
    expect(p).toContain('want="viafrei-database $VERSION schema-head $HEAD"');
    expect(p).toContain('run: scripts/ghcr-not-released.sh "$IMAGE" "$VERSION"');
    expect(p.indexOf("scripts/ghcr-not-released.sh")).toBeLessThan(p.indexOf("      - id: build\n"));
    expect(p).toContain("\n          platforms: linux/amd64\n          provenance: mode=max\n");
    for (const n of workflows) expect(readFileSync(join(WF, n), "utf8"), n).not.toMatch(/arm64|qemu/i);
    expect(p).toContain("provenance: mode=max");
    expect(p).toContain('cosign sign --yes "$IMAGE@$DIGEST"');
    expect(p).toContain("format: spdx-json");
    expect(p).toContain("cosign attest --yes --type spdxjson");
    for (const l of ["version", "revision", "source"]) expect(p).toContain(`org.opencontainers.image.${l}=`);
    expect(p).not.toMatch(/de\.viafrei\.tenant/);
  });

  it("the verification identity accepts release.yml of this repository on a version tag only", () => {
    const re = new RegExp(env("IDENTITY"));
    const base = "https://github.com/mavrovde/viafrei-database/.github/workflows/";
    expect(re.test(`${base}release.yml@refs/tags/v1.2.3`)).toBe(true);
    for (const bad of [
      `${base}release.yml@refs/heads/main`,
      `${base}release.yml@refs/heads/v1.2.3`,
      `${base}release.yml@refs/pull/1/merge`,
      `${base}release-please.yml@refs/tags/v1.2.3`,
      `${base}release.yml@refs/tags/v1.2.3-rc.1`,
      `${base}ci.yml@refs/tags/v1.2.3`,
      "https://github.com/someone/viafrei-database/.github/workflows/release.yml@refs/tags/v1.2.3",
      `${base}release.yml@refs/tags/v1.2.3/x`,
      `${base}releaseXyml@refs/tags/v1.2.3`,
      `https://evil.example/${base}release.yml@refs/tags/v1.2.3`,
    ]) {
      expect(re.test(bad), bad).toBe(false);
    }
    expect(job(release, "verify")).toContain('--certificate-identity-regexp "$IDENTITY" --certificate-oidc-issuer "$ISSUER" --certificate-github-workflow-sha "$COMMIT"');
    expect(job(release, "verify")).toContain("COMMIT: ${{ needs.gate.outputs.commit }}");
    expect(env("ISSUER")).toBe("https://token.actions.githubusercontent.com");
  });

  it("the release document tells users to verify against the same identity, and that the signing commit is on main", () => {
    const doc = readFileSync(join(REPO, "docs", "releasing.md"), "utf8");
    expect(doc.split(`--certificate-identity-regexp '${env("IDENTITY")}'`).length - 1).toBe(2);
    expect(doc).toContain("--output json | jq -r '.[0].optional.githubWorkflowSha')");
    expect(doc).toContain('gh api "repos/mavrovde/viafrei-database/compare/main...$sha" --jq .status   # must print identical or behind');
  });

  it("the release document says which tag :latest follows, and SECURITY.md the tag ruleset and the first-release rule", () => {
    const releasing = readFileSync(join(REPO, "docs", "releasing.md"), "utf8");
    expect(releasing).toContain("A tag whose release failed still counts");
    const sec = readFileSync(join(REPO, "SECURITY.md"), "utf8");
    expect(sec).toContain("No one may move or delete a `v*` tag but a repository\n  administrator");
    expect(sec).toContain("scripts/ghcr-not-released.sh");
    // The one repository setting the release-please path needs, with why it is safe, and the recoveries.
    expect(releasing).toContain('"Allow GitHub Actions to\ncreate and approve pull requests")');
    expect(releasing).toContain("`main` requires 0 approving reviews");
    for (const r of ["`gh workflow run release.yml --ref vX.Y.Z`", "`gh run rerun <run-id> --failed`"]) expect(releasing).toContain(r);
  });
});

describe("permissions", () => {
  it("are read-only for the workflow and every job but publish, tag and release-page", () => {
    expect(release).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(permissions(job(release, "gate"))).toEqual(["contents: read", "actions: read"]);
    // the called workflow and its jobs read alone
    expect(mutation).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(mutation).not.toMatch(/: write/);
    expect(permissions(job(release, "publish"))).toEqual(["contents: read", "packages: write", "id-token: write", "attestations: write"]);
    expect(permissions(job(release, "verify"))).toEqual(["contents: read", "packages: read", "attestations: read"]);
    expect(permissions(job(release, "tag"))).toEqual(["contents: read", "packages: write"]);
    expect(permissions(job(release, "release-page"))).toEqual(["contents: write"]);
  });

  it("release-please.yml grants each job what it uses, and nothing can publish an image", () => {
    expect(releasePlease).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(jobNamesById(releasePlease)).toEqual(["ready", "release-please", "approve", "tag"]);
    expect(permissions(job(releasePlease, "ready"))).toEqual(["contents: read", "actions: read"]);
    expect(permissions(job(releasePlease, "release-please"))).toEqual(["contents: write", "pull-requests: write"]);
    expect(permissions(job(releasePlease, "approve"))).toEqual(["contents: read", "actions: write", "pull-requests: write"]);
    expect(permissions(job(releasePlease, "tag"))).toEqual(["contents: write", "actions: write"]);
    expect(releasePlease).not.toMatch(/packages: write|id-token: write|attestations: write/);
  });

  it("no expression is expanded inside a run script of any workflow (template injection)", () => {
    for (const n of workflows) {
      const lines = readFileSync(join(WF, n), "utf8").split("\n");
      let block = -1; // the indent of the `run:` key whose block we are in, or -1
      for (const l of lines) {
        const indent = l.length - l.trimStart().length;
        if (block >= 0 && (l.trim() === "" || indent > block)) {
          expect(l, `${n}: ${l}`).not.toMatch(/\$\{\{/);
          continue;
        }
        block = -1;
        const m = /^(\s*)(?:- )?run: (.*)$/.exec(l);
        if (l === "      run: ${{ steps.plan.outputs.run }}") continue; // an output of the night's question, not a script
        if (m === null) continue;
        if (/^[|>]-?$/.test(m[2] ?? "")) block = (m[1] ?? "").length;
        else expect(m[2], `${n}: ${l}`).not.toMatch(/\$\{\{/);
      }
    }
  });
});

describe("pins", () => {
  // The versions the release was reviewed with; Dependabot proposes a change, a review accepts it here.
  const PINS: Record<string, string> = {
    "actions/checkout": "3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/setup-node": "8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce", // v7.2.0
    "docker/setup-buildx-action": "f87e5991a6d7451dcb8d9637bfbc97413f497069",
    "docker/login-action": "8aa5831fb8d48d8f76594c7ddde61ae58019f550",
    "docker/build-push-action": "c3c9e263c25d99ce0380d002d59b67737d91b0dc",
    "sigstore/cosign-installer": "881c63bd87e38389154debd8331404ce7ca8a3ab",
    "actions/attest-build-provenance": "4d101475d8b20a2381f78447822ac1eab6504dd8",
    "anchore/sbom-action": "dfcb83b97731532d72be422cbc51ee64adb6fd56",
    // the shards' measured costs, joined by the fan-in into the next cost file.
    "actions/upload-artifact": "cf430e030ddbb5b0abf93d22962f4752f3646cd9", // v7.0.2
    "actions/download-artifact": "9000827ccba6bdab643e8b6fd33ac0654aef8333", // v8.0.2
  };

  it("every action in every workflow is pinned by a full commit SHA", () => {
    for (const n of workflows) {
      for (const m of readFileSync(join(WF, n), "utf8").matchAll(/uses: (\S+)/g)) {
        // a workflow of this repository, called by its path, is pinned by the commit that runs it
        if ((m[1] ?? "").startsWith("./.github/workflows/")) continue;
        expect(m[1], `${n}: ${m[1] ?? ""}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("release-please.yml uses exactly the reviewed pins", () => {
    const RP_PINS: Record<string, string> = {
      "actions/checkout": PINS["actions/checkout"] ?? "",
      "actions/setup-node": PINS["actions/setup-node"] ?? "",
      "googleapis/release-please-action": "668c1de704f17c706ec89857d41bc761a4835d9a", // v5.0.2
    };
    const used = [...releasePlease.matchAll(/uses: ([\w.-]+\/[\w.-]+)@([0-9a-f]{40})/g)].map((m) => [m[1] ?? "", m[2] ?? ""] as const);
    expect(new Set(used.map(([a]) => a))).toEqual(new Set(Object.keys(RP_PINS)));
    for (const [a, sha] of used) expect(sha, a).toBe(RP_PINS[a]);
  });

  it("the release uses exactly the reviewed pins", () => {
    const used = [...`${release}\n${mutation}`.matchAll(/uses: ([\w.-]+\/[\w.-]+)@([0-9a-f]{40})/g)].map((m) => [m[1] ?? "", m[2] ?? ""] as const);
    expect(new Set(used.map(([a]) => a))).toEqual(new Set(Object.keys(PINS)));
    for (const [a, sha] of used) expect(sha, a).toBe(PINS[a]);
  });

  it("the setup-node version is the image's Node", () => {
    const node = /FROM node:([0-9.]+)-alpine/.exec(readFileSync(join(REPO, "Dockerfile"), "utf8"))?.[1];
    expect(node).toMatch(/^\d+\.\d+\.\d+$/);
    for (const n of workflows) for (const m of readFileSync(join(WF, n), "utf8").matchAll(/node-version: (\S+)/g)) expect(m[1], n).toBe(node);
  });
});

/** The run block of a named step, dedented, as the runner hands it to bash. */
export function stepScript(text: string, id: string, name: string): string {
  const body = job(text, id);
  const at = body.indexOf(`\n      - name: ${name}\n`);
  if (at < 0) throw new Error(`no step '${name}' in ${id}`);
  const m = /\n {8}run: \|\n((?: {10}.*\n)+)/.exec(body.slice(at));
  if (m?.[1] === undefined) throw new Error(`step '${name}' has no run block`);
  return m[1].replace(/^ {10}/gm, "");
}

/** The exit status of a run block under `vars`, as the runner runs it. */
export function runStep(script: string, vars: Record<string, string>): number {
  try {
    execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], { env: { PATH: process.env["PATH"] ?? "", ...vars }, stdio: "ignore" });
    return 0;
  } catch (e) {
    return (e as { status?: number }).status ?? -1;
  }
}

/** The mutation check: the plan's mutants, each shard its whole slice, never optional. */
export function mutantsFaults(mutation: string): string[] {
  const plan = job(mutation, "plan");
  const shards = job(mutation, "shards");
  const fanIn = job(mutation, "check");
  const faults: string[] = [];
  // Each shard runs its whole slice, k of n; the shards and their count are one answer of the plan, so the slices are the whole selection (test/mutants.test.ts).
  if (!/\n {6}- name: Every mutant of the shard\n {8}env:\n {10}TEST_DATABASE_URL: \S+\n {10}SHARD: \$\{\{ matrix\.shard \}\}\n {10}COUNT: \$\{\{ needs\.plan\.outputs\.count \}\}\n {8}run: npm run mutate -- --from "\$RUNNER_TEMP\/mutant-selection\.txt" --shard "\$SHARD\/\$COUNT" --costs-out "mutant-costs-\$SHARD\.tsv" --killed-out "mutant-killed-\$SHARD\.txt"\n/.test(shards)) faults.push("a shard does not run its whole slice of the selection");
  if (!shards.includes(`\n    strategy:\n      fail-fast: false\n      max-parallel: ${String(PARALLEL)}\n      matrix:\n        shard: \${{ fromJSON(needs.plan.outputs.shards) }}\n    services:\n`)) faults.push("the matrix is not the plan's shards, as many at a time as the plan counts on");
  if (!shards.includes("\n    needs: plan\n    if: needs.plan.outputs.count != '0'\n")) faults.push("the shards do not run on every plan with a mutant");
  if (!fanIn.includes("\n    needs: [plan, shards]\n    if: ${{ always() }}\n")) faults.push("the fan-in does not always run after the plan and the shards");
  if (mutation.includes("continue-on-error")) faults.push("the mutation check may fail without failing the night");
  if (!plan.includes(`gh run download "$REPEAT" --pattern 'mutant-killed-*' --dir "$RUNNER_TEMP/killed"; then args+=(--base "$FROM" --killed "$RUNNER_TEMP/killed")`)) faults.push("a repeat is not told what was killed");
  return faults;
}

/**
 * What the verify job must do to the pushed digest before the tag job may
 * point a tag at it: the provenance attestation checked and the image smoked.
 */
export function verifyFaults(release: string): string[] {
  const faults: string[] = [];
  const v = job(release, "verify");
  if (!v.includes('\n        run: scripts/again.sh gh attestation verify "oci://$IMAGE@$DIGEST" --repo "$GH_REPO" --signer-workflow mavrovde/viafrei-database/.github/workflows/release.yml --source-ref "$GITHUB_REF" --source-digest "$COMMIT"\n')) faults.push("verify does not run gh attestation verify on the digest");
  if (!v.includes('\n        run: scripts/again.sh cosign verify-attestation "$IMAGE@$DIGEST" --type spdxjson --certificate-identity-regexp "$IDENTITY" --certificate-oidc-issuer "$ISSUER" --certificate-github-workflow-sha "$COMMIT" > /dev/null\n')) faults.push("verify does not check the SBOM attestation");
  if (!v.includes("\n          IMAGE_REF: ${{ env.IMAGE }}@${{ needs.publish.outputs.digest }}\n        run: IMAGE=\"$IMAGE_REF\" scripts/image-smoke.sh\n")) faults.push("verify does not smoke the published digest");
  if (!job(release, "tag").includes("\n    needs: [gate, publish, verify]\n")) faults.push("the tag job does not wait for verify");
  return faults;
}

/** The ids of a workflow's jobs, in order. */
export function jobNamesById(text: string): string[] {
  const jobs = text.slice(text.indexOf("\njobs:\n"));
  return [...jobs.matchAll(/\n {2}([a-z][\w-]*):\n/g)].map((m) => m[1] ?? "");
}

/** Every job's `name:` in a workflow, in file order. */
export function jobNames(text: string): string[] {
  const jobs = text.slice(text.indexOf("\njobs:\n"));
  return [...jobs.matchAll(/\n {2}[a-z][\w-]*:\n {4}name: (.+)\n/g)].map((m) => (m[1] ?? "").trim().replace(/^"(.*)"$/, "$1"));
}

/** The Checks table of docs/checks.md as "Workflow | Job" pairs. */
export function listedChecks(doc: string): string[] {
  const at = doc.indexOf("\n## Checks\n");
  if (at < 0) return [];
  const section = doc.slice(at + 1, doc.indexOf("\n## ", at + 1));
  return [...section.matchAll(/^\| ([^|]+?) \| ([^|]+?) \| /gm)].map((m) => `${m[1] ?? ""} | ${m[2] ?? ""}`).filter((r) => r !== "Workflow | Job" && !r.startsWith("---"));
}

const THRESHOLD = (k: string): RegExp => new RegExp(`\\n\\s+${k}: (\\d+(?:\\.\\d+)?),\\n`);

/** What the coverage gate needs from vitest.coverage.config.ts: the four thresholds, each above zero. */
export function thresholdFaults(config: string): string[] {
  const at = config.indexOf("thresholds:");
  return ["lines", "branches", "functions", "statements"].flatMap((k) => {
    const m = at < 0 ? null : THRESHOLD(k).exec(config.slice(at));
    if (m === null) return [`${k}: no threshold`];
    return Number(m[1]) > 0 ? [] : [`${k}: threshold ${m[1] ?? ""} is not above zero`];
  });
}

/**
 * Every job after the gate builds, verifies and tags the commit the gate
 * judged, never whatever the tag names by then; the gate refuses a tag that no
 * longer names the commit the run was started for. One release runs at a time.
 */
export function checkoutFaults(release: string): string[] {
  const faults: string[] = [];
  for (const id of ["publish", "verify", "tag"]) {
    const j = job(release, id);
    if (!j.includes("\n        with:\n          ref: ${{ needs.gate.outputs.commit }}\n")) faults.push(`${id} does not check out the gate's commit`);
    if (j.includes("ref: refs/tags/")) faults.push(`${id} checks out the tag ref`);
  }
  if (!job(release, "gate").includes('[[ $commit == "$GITHUB_SHA" ]] || {')) faults.push("the gate does not refuse a tag that has moved off github.sha");
  if (!release.includes("\nconcurrency:\n  group: release\n  cancel-in-progress: false\n")) faults.push("releases are not serialised in one group");
  return faults;
}

/** The gate's own refusal of a run that is not on a tag, word for word. */
export const GATE_REF_ERROR = "::error::release gate: this run is on $GITHUB_REF, not on a tag; start a release on its tag (gh workflow run release.yml --ref vX.Y.Z)";

/**
 * How release.yml binds every run to its tag, whatever started it: the run is
 * on refs/tags/<tag> (so github.sha, which the certificate records, is the
 * tag's commit), the tag still names github.sha, a non-vX.Y.Z tag is a quiet
 * no-op on a tag push only, and a page already published is refused.
 */
export function bindingFaults(release: string): string[] {
  const faults: string[] = [];
  const gate = job(release, "gate");
  if (!release.includes("\n  TAG: ${{ github.ref_name }}\n")) faults.push("the tag is not the ref the run is on");
  const steps = gate.slice(gate.indexOf("\n    steps:\n"));
  const first = steps.slice(steps.indexOf("\n      - "), steps.indexOf("\n      - ", steps.indexOf("\n      - ") + 1));
  if (!first.startsWith("\n      - name: The run is on its tag\n") || !first.includes(`[[ $GITHUB_REF == "refs/tags/$TAG" ]] || { echo "${GATE_REF_ERROR}"; exit 1; }`)) faults.push("the gate's first step does not refuse a run that is not on its tag");
  if (!gate.includes("[[ $GITHUB_EVENT_NAME == push ]] || {")) faults.push("a non-vX.Y.Z tag is a quiet no-op however the run started");
  if (!gate.includes('if page=$(gh api "repos/$GH_REPO/releases/tags/$TAG" --jq .html_url 2>&1); then\n')) faults.push("a published release page is not refused");
  const at = gate.indexOf('[[ $commit == "$GITHUB_SHA" ]] || {');
  if (at < 0 || gate.indexOf("echo \"publish=true\"") < at) faults.push("the gate says publish before it has bound the commit");
  return faults;
}

/**
 * What release-please.yml must do between the release commit and release.yml:
 * run only after CI and Security passed on main, then refuse a tag that is
 * not a plain vX.Y.Z or exists already, check CI on the release commit FIRST,
 * create an annotated tag on exactly that commit, and call release.yml with
 * release-please's tag and sha, never github.sha.
 */
export function releasePleaseFaults(rp: string, wf: (name: string) => string): string[] {
  const faults: string[] = [];
  const names = (/\n {4}workflows: \[(.*)\]\n/.exec(rp)?.[1] ?? "").split(", ");
  const actual = ["ci.yml", "security.yml"].map((n) => /\nname: (.+)\n/.exec(wf(n))?.[1] ?? "");
  if (names.join() !== actual.join() || !rp.includes("\n    types: [completed]\n    branches: [main]\n")) faults.push("it does not follow CI and Security on main");
  const ready = job(rp, "ready");
  if (!ready.includes("github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_repository.full_name == github.repository")) faults.push("a run that did not succeed on a push to this repository is followed");
  if (!ready.includes('node scripts/ci-gate.ts "$sha" "$GH_REPO" < "$RUNNER_TEMP/runs.json" || rc=$?')) faults.push("ready does not ask scripts/ci-gate.ts");
  if (!job(rp, "release-please").includes("\n    needs: ready\n    if: needs.ready.outputs.ready == 'true'\n")) faults.push("release-please runs before CI and Security both passed");
  const t = job(rp, "tag");
  if (!t.includes("\n    if: needs.release-please.outputs.created == 'true'\n")) faults.push("the tag job runs without a release");
  if (!t.includes("[[ $TAG =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]] || {")) faults.push("a tag that is not vX.Y.Z is not refused");
  if (!t.includes("[[ $SHA =~ ^[0-9a-f]{40}$ ]] || {")) faults.push("a commit that is not a 40-hex sha is not refused");
  const gate = t.indexOf('node scripts/ci-gate.ts "$SHA" "$GH_REPO" < "$RUNNER_TEMP/runs.json"\n');
  const exists = t.indexOf('if out=$(gh api "repos/$GH_REPO/git/ref/tags/$TAG" --jq .object.sha 2>&1); then\n');
  const create = t.indexOf('gh api -X POST "repos/$GH_REPO/git/tags"');
  if (gate < 0 || create < 0 || gate > create) faults.push("the tag is created before CI is checked on the release commit");
  if (exists < 0 || exists > create || !t.includes("*\"HTTP 404\"*")) faults.push("an existing tag is not refused");
  if (!t.includes('-f object="$SHA" -f type=commit') || !t.includes('-f ref="refs/tags/$TAG" -f sha="$obj"')) faults.push("the tag is not an annotated tag on the release commit");
  if (!t.includes('[[ $type == tag ]] || {') || !t.includes('--jq .object.sha) == "$SHA" ]]')) faults.push("the tag is not read back");
  for (const id of jobNamesById(rp)) {
    const j = job(rp, id);
    const checkouts = j.split("uses: actions/checkout@").length - 1;
    if (checkouts > j.split("persist-credentials: false").length - 1) faults.push(`${id} keeps the checkout's credentials`);
  }
  const needsLine = /\n {4}needs: (?:\[(.*)\]|(\S+))\n/.exec(t);
  const needs = (needsLine?.[1] ?? needsLine?.[2] ?? "").split(", ").filter((x) => x !== "");
  if (needs.join() !== "release-please") faults.push("the tag job does not depend on the release-please action alone");
  const ids = jobNamesById(rp);
  for (const id of needs) if (ids.includes(id) && job(rp, id).includes("approve-release-runs.sh")) faults.push(`the tag job waits for the approval (in ${id})`);
  const approve = ids.includes("approve") ? job(rp, "approve") : "";
  if (!approve.includes("\n    needs: release-please\n    if: needs.release-please.outputs.pr != ''\n") || !approve.includes('scripts/approve-release-runs.sh "$branch"')) faults.push("the approval is not its own job after release-please");
  const dispatch = t.indexOf('\n          gh workflow run release.yml --ref "$TAG"\n');
  const readBack = t.indexOf('--jq .object.sha) == "$SHA" ]]');
  if (dispatch < 0) faults.push("release.yml is not started on the tag");
  else if (readBack < 0 || dispatch < readBack) faults.push("release.yml is started before the tag is read back");
  if (!t.includes('runs?event=workflow_dispatch&head_sha=$SHA') || !t.includes('select(.head_branch == \\"$TAG\\")') || !t.includes("(( SECONDS < deadline )) || {")) faults.push("the release run is not found within a bounded wait");
  if (!t.includes("              in_progress) break ;;\n") || !t.includes("[[ $conclusion != cancelled ]] || {")) faults.push("a release run that never started, or was cancelled, is accepted");
  if (!t.includes('\\"\\")\\"") || found=""\n')) faults.push("a failed read of the release runs ends the wait instead of being retried");
  if (/\n {4}uses: |workflow_call/.test(rp)) faults.push("release.yml is called rather than started on the tag");
  const out = job(rp, "release-please");
  if (!out.includes("\n      tag: ${{ steps.rp.outputs.tag_name }}\n      sha: ${{ steps.rp.outputs.sha }}\n")) faults.push("the tag and sha are not release-please's outputs");
  // A draft release has no tag, and release-please then counts from bootstrap-sha: the pull request
  // is built in a run of its own, only once the manifest's version has its tag.
  const rpStep = out.slice(out.indexOf("      - id: rp\n"), out.indexOf("\n      - ", out.indexOf("      - id: rp\n") + 1));
  if (!rpStep.includes("\n          skip-github-pull-request: true") || rpStep.includes("skip-github-release")) faults.push("the release pull request is built in the run that drafts a release");
  const prAt = out.indexOf("      - id: pr\n");
  const prStep = prAt < 0 ? "" : out.slice(prAt);
  if (!prStep.startsWith("      - id: pr\n        if: steps.tagged.outputs.tagged == 'true'\n        uses: googleapis/release-please-action@") || !prStep.includes("\n          skip-github-release: true\n") || !out.includes("\n      pr: ${{ steps.pr.outputs.pr }}\n")) faults.push("the release pull request is built before the released version is tagged");
  const tagged = out.indexOf("        id: tagged\n");
  if (tagged < 0 || tagged > prAt || !out.includes('"repos/$GH_REPO/contents/.release-please-manifest.json?ref=main"') || !out.includes('if out=$(gh api "repos/$GH_REPO/git/ref/tags/v$v" --jq .object.sha 2>&1); then\n            echo "tagged=true"')) faults.push("the released version's tag is not checked before the pull request");
  const refresh = t.indexOf("\n        run: gh workflow run release-please.yml --ref main");
  if (refresh < 0 || readBack < 0 || refresh < readBack) faults.push("the release pull request is not rebuilt once the tag exists");
  else if (dispatch >= 0 && refresh < dispatch) faults.push("release-please is started again before release.yml is started on the tag");
  if (refresh >= 0 && !t.includes('\n        run: gh workflow run release-please.yml --ref main || echo "::warning::could not start release-please again; the next push to main builds the release pull request"\n')) faults.push("a failed start of release-please fails the tag job after the release has started");
  if (!rp.includes("\nconcurrency:\n  group: release-please\n  cancel-in-progress: false\n")) faults.push("release-please runs are not serialised");
  return faults;
}

/** The last job: the draft gets the digest and the verify commands, and only then is published. */
export function releasePageFaults(release: string): string[] {
  const faults: string[] = [];
  const j = job(release, "release-page");
  if (!j.includes("[[ $draft == true ]] || {")) faults.push("a published release is edited");
  if (!j.includes('[[ $body != *"## Container image"* ]] || {')) faults.push("a draft is given a second image section");
  const notes = j.indexOf("} > \"$notes\"");
  const patch = j.indexOf('-F "body=@$notes" -F draft=false');
  if (notes < 0 || patch < notes) faults.push("the draft is published without the notes");
  if (!j.includes('-F draft=false -f make_latest="$HIGHEST"')) faults.push("the page is published without saying whether it is the latest");
  for (const want of ['"$IMAGE" "$DIGEST" "$IDENTITY" "$ISSUER" "$COMMIT"', '--source-ref %s --source-digest %s', "--type spdxjson"]) if (!j.includes(want)) faults.push(`the notes lack ${want}`);
  if (!j.includes('[[ $got == "$id false" ]] || {') || !j.includes('grep -qF "$DIGEST"')) faults.push("the published page is not read back");
  return faults;
}

/** The licences dependency review allows, against every licence in package-lock.json. */
export function licenceFaults(security: string, lock: { packages: Record<string, { license?: string }> }): string[] {
  const dr = job(security, "dependency-review");
  if (dr.includes("deny-licenses:")) return ["dependency review uses the deprecated deny-licenses"];
  const allowed = new Set((/\n {10}allow-licenses: (.+)\n/.exec(dr)?.[1] ?? "").split(",").map((l) => l.trim()).filter((l) => l !== ""));
  if (allowed.size === 0) return ["dependency review allows no licence list"];
  const used = new Set(Object.entries(lock.packages).filter(([p]) => p !== "").map(([, v]) => v.license ?? "(none)"));
  return [...used].filter((l) => !allowed.has(l)).sort().map((l) => `${l} is in the tree but not allowed`);
}

/** The runtime stage ships no npm or npx (scripts/image-smoke.sh checks the built image). */
export function runtimeFaults(dockerfile: string): string[] {
  const runtime = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
  if (!runtime.includes(" && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \\\n")) return ["the runtime stage still ships npm"];
  return [];
}

/** The Lint job runs actionlint, pinned by digest, over every workflow. */
export function actionlintFaults(ci: string): string[] {
  const lint = job(ci, "lint");
  if (!lint.includes('\n      - name: actionlint\n        run: docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint@sha256:887a259a5a534f3c4f36cb02dca341673c6089431057242cdc931e9f133147e9 -no-color\n')) return ["the Lint job does not run actionlint pinned by digest"];
  return [];
}

/** The coverage steps of the Coverage shard jobs and of their fan-in, Integration tests (PostGIS), as CI must run them. */
export function coverageFaults(ci: string): string[] {
  const faults: string[] = [];
  const shards = job(ci, "coverage-shards");
  const integ = job(ci, "integration");
  if (!shards.includes("\n        shard: [1, 2, 3, 4, 5]\n")) faults.push("the coverage shards are not the five of the matrix");
  if (!shards.includes("\n    timeout-minutes: 15\n")) faults.push("a coverage shard may run past 15 minutes");
  if (!shards.includes('\n        run: npm run coverage:shard -- --shard "$SHARD/5"\n')) faults.push("the shard job does not run its shard of npm run coverage:shard");
  if (shards.includes("\n        run: npm run test:db\n") || integ.includes("\n        run: npm run test:db\n")) faults.push("the coverage jobs still run plain test:db");
  if (/\n {10}POSTGRES_DB:/.test(shards)) faults.push("the shard database is the image's POSTGRES_DB, not a plain create database");
  if (!shards.includes("-c 'create database viafrei_empty'\n")) faults.push("the shard job does not make its database with a plain create database");
  if (!shards.includes('VF_REQUIRE_DB: "1"')) faults.push("the coverage run may skip the database (no VF_REQUIRE_DB)");
  if (!/uses: actions\/upload-artifact@[0-9a-f]{40} # v\S+\n {8}with:\n {10}name: coverage-blob-\$\{\{ matrix\.shard \}\}\n {10}path: \.vitest\/blob\/\n {10}include-hidden-files: true\n {10}if-no-files-found: error\n/.test(shards)) faults.push("a shard's blob is not uploaded");
  if (!integ.includes("\n    needs: [tree, coverage-shards]\n    if: ${{ always() }}\n")) faults.push("the fan-in can be skipped when a shard fails or the run is cancelled");
  if (!integ.includes("\n          SHARDS: ${{ needs.coverage-shards.result }}\n") || !integ.includes("[[ $SHARDS == success ]] ||")) faults.push("the fan-in does not fail on a shard that did not finish green");
  if (!integ.includes("\n          pattern: coverage-blob-*\n          path: .vitest/blob\n          merge-multiple: true\n")) faults.push("the fan-in does not download every shard's blob");
  if (!integ.includes("(( n == 5 ))") || !integ.includes("-name 'blob-*-5.json'")) faults.push("the fan-in does not count the five blobs");
  if (!integ.includes("\n        run: npm run coverage:merge\n")) faults.push("the integration job does not run npm run coverage:merge");
  if (!integ.includes("\n        run: npm run coverage:schema\n")) faults.push("the integration job does not run the schema coverage gate");
  if (!integ.includes('node scripts/coverage-summary.ts coverage/coverage-summary.json >> "$GITHUB_STEP_SUMMARY"')) faults.push("no coverage summary in the job summary");
  if (!integ.includes("\n        run: node scripts/coverage-summary.ts --check-badge README.md coverage/coverage-summary.json\n")) faults.push("the coverage badge is not compared with the measurement");
  if (!/uses: actions\/upload-artifact@[0-9a-f]{40} # v\S+\n {8}with:\n {10}name: coverage\n {10}path: coverage\/\n/.test(integ)) faults.push("the coverage directory is not uploaded");
  return faults;
}

/**
 * The shard and merge scripts: a shard is the coverage run with every threshold
 * set to zero and a blob written, so the gate is the merged figure; the merge
 * reads the config's thresholds unchanged.
 */
export function shardScriptFaults(scripts: Record<string, string>): string[] {
  const faults: string[] = [];
  const base = "vitest run --config vitest.coverage.config.ts --coverage";
  const zero = ["lines", "functions", "branches", "statements"].map((k) => `--coverage.thresholds.${k}=0`).join(" ");
  if (scripts["coverage:shard"] !== `${base} ${zero} --reporter=default --reporter=blob`) faults.push("coverage:shard is not the coverage run with a blob and no threshold of its own");
  if (scripts["coverage:merge"] !== `${base} --merge-reports`) faults.push("coverage:merge does not merge the blobs under the config's thresholds");
  return faults;
}

/** What SECURITY.md says starts each check, against the workflows' own triggers. */
export function triggerFaults(security: string, wf: (name: string) => string): string[] {
  const faults: string[] = [];
  const on = (text: string): string => /\non:\n([^]*?)\n(?=[a-z])/.exec(text)?.[1] ?? "";
  if (!security.includes("The nightly mutation run alone has a schedule.")) faults.push("SECURITY.md does not say which workflow has a schedule");
  for (const n of workflows) if (n !== "mutation-nightly.yml" && on(wf(n)).includes("schedule:")) faults.push(`${n} has a schedule`);
  for (const n of ["ci.yml", "security.yml"]) if (!/\n {2}pull_request:\n {4}branches: \[main\]\n/.test(`\n${on(wf(n))}\n`) || !/push:\n\s+branches: \[main\]/.test(on(wf(n)))) faults.push(`${n} no longer runs on pull requests into main alone and pushes to main`);
  const sc = on(wf("scorecard.yml"));
  if (!sc.includes("branch_protection_rule:") || sc.includes("push:") || sc.includes("pull_request:")) faults.push("scorecard.yml no longer runs on a branch-protection change only");
  if (!job(wf("security.yml"), "dependency-review").includes("\n    if: github.event_name == 'pull_request'\n")) faults.push("dependency review is no longer pull-request only");
  if (!security.includes("| dependency review | Security | pull requests only")) faults.push("SECURITY.md does not say dependency review runs on pull requests only");
  if (!security.includes("| OpenSSF Scorecard | Scorecard | on a branch-protection change |")) faults.push("SECURITY.md does not say when Scorecard runs");
  return faults;
}

/**
 * The spared coverage run: the `tree` job asks scripts/same-tree.sh on a push only, the shards run on every answer but
 * 'true', and no other job is conditional, so a required job is never skipped (a skipped one reads as passed).
 */
export function treeFaults(ci: string, security: string): string[] {
  const faults: string[] = [];
  const t = job(ci, "tree");
  if (!t.includes("\n    if: github.event_name == 'push'\n")) faults.push("tree runs on more than a push");
  if (!t.includes('\n        run: scripts/same-tree.sh "$GITHUB_SHA" ci.yml\n')) faults.push("tree does not ask scripts/same-tree.sh about ci.yml");
  if (!job(ci, "coverage-shards").includes("\n    needs: tree\n    if: ${{ !cancelled() && needs.tree.outputs.same != 'true' }}\n")) faults.push("the shards are spared on more, or less, than a tested tree");
  const conditional = [...jobNamesById(ci).map((id) => [ci, id] as const), ...jobNamesById(security).map((id) => [security, id] as const)]
    .filter(([text, id]) => jobIf(text, id) !== "" && jobIf(text, id) !== "always()")
    .map(([, id]) => id);
  if (conditional.join() !== "tree,coverage-shards,dependency-review") faults.push(`the jobs that can be skipped are ${conditional.join(", ")}`);
  return faults;
}

describe("a push to main whose tree the pull request tested", () => {
  const ci = readFileSync(join(WF, "ci.yml"), "utf8");
  const security = readFileSync(join(WF, "security.yml"), "utf8");
  it("spares the coverage shards and nothing else", () => {
    expect(treeFaults(ci, security)).toEqual([]);
  });
  it("a planted break goes red", () => {
    const plant = (from: string, to: string): string[] => {
      expect(ci).toContain(from);
      return treeFaults(ci.replace(from, to), security);
    };
    expect(plant("    if: github.event_name == 'push'\n", "    if: always()\n")).toEqual(["tree runs on more than a push", "the jobs that can be skipped are coverage-shards, dependency-review"]);
    expect(plant('"$GITHUB_SHA" ci.yml', '"$GITHUB_SHA" security.yml')).toEqual(["tree does not ask scripts/same-tree.sh about ci.yml"]);
    expect(plant("needs.tree.outputs.same != 'true'", "needs.tree.outputs.same == 'false'")).toEqual(["the shards are spared on more, or less, than a tested tree"]);
    expect(plant("    name: Lint\n", "    name: Lint\n    if: github.event_name == 'pull_request'\n")).toEqual(["the jobs that can be skipped are lint, tree, coverage-shards, dependency-review"]);
  });
  it("Integration tests (PostGIS) passes on green shards, or on spared ones of a push whose tree job said so, and on nothing else", () => {
    const script = stepScript(ci, "integration", "Every coverage shard finished green");
    const passes = (GITHUB_EVENT_NAME: string, SHARDS: string, TREE: string, SAME: string): boolean => runStep(script, { GITHUB_EVENT_NAME, SHARDS, TREE, SAME }) === 0;
    expect(passes("pull_request", "success", "skipped", "")).toBe(true);
    expect(passes("push", "success", "success", "false")).toBe(true);
    expect(passes("push", "skipped", "success", "true")).toBe(true);
    for (const c of [["pull_request", "skipped", "skipped", ""], ["pull_request", "skipped", "success", "true"], ["push", "skipped", "failure", "true"], ["push", "skipped", "success", "false"], ["push", "skipped", "success", ""], ["push", "failure", "success", "true"], ["push", "cancelled", "success", "true"], ["pull_request", "cancelled", "skipped", ""]] as const) expect(passes(c[0], c[1], c[2], c[3]), c.join(" ")).toBe(false);
  });
});

/** Runs a script of this repository with a stand-in gh that answers by the start of the path; a path without an answer is a failed read. */
function withGh(script: string, args: string[], answers: Record<string, string>): { out: string; status: number } {
  const dir = mkdtempSync(join(tmpdir(), "vf-gh-"));
  // the longest path first: `actions/runs/7/jobs` before a shorter one
  const cases = Object.entries(answers).sort((a, b) => b[0].length - a[0].length).map(([k, v]) => `  *"repos/o/r/${k}"*) printf '%s\\n' '${v}' ;;`);
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env bash\ncase "$*" in\n${cases.join("\n")}\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
  const out = join(dir, "out");
  writeFileSync(out, "");
  let status = 0;
  try {
    execFileSync(join(REPO, "scripts", script), args, { env: { PATH: process.env["PATH"] ?? "", GH_REPO: "o/r", GH_BIN: join(dir, "gh"), GITHUB_OUTPUT: out }, stdio: "ignore" });
  } catch (e) {
    status = (e as { status?: number }).status ?? -1;
  }
  return { out: readFileSync(out, "utf8").trim(), status };
}
const [A40, B40, C40] = ["a", "b", "c"].map((c) => c.repeat(40)) as [string, string, string];

describe("scripts/same-tree.sh", () => {
  const JOBS = "skipped Tree tested already\nsuccess Lint\nsuccess Integration tests (PostGIS)";
  const ok: Record<string, string> = {
    [`commits/${A40}/pulls`]: B40,
    [`git/commits/${A40}`]: C40,
    [`git/commits/${B40}`]: C40,
    "actions/workflows/ci.yml/runs": "7 completed success",
    "actions/runs/7/jobs": JOBS,
  };
  const without = (k: string): Record<string, string> => Object.fromEntries(Object.entries(ok).filter(([x]) => x !== k));
  it("says true when the head has exactly the same tree and every job of its run passed", () => {
    expect(withGh("same-tree.sh", [A40, "ci.yml"], ok)).toEqual({ out: "same=true", status: 0 });
  });
  it.each<[string, Record<string, string>]>([
    ["another tree", { ...ok, [`git/commits/${B40}`]: "d".repeat(40) }],
    ["no pull request", { ...ok, [`commits/${A40}/pulls`]: "" }],
    ["two pull requests", { ...ok, [`commits/${A40}/pulls`]: `${B40}\n${B40}` }],
    ["a failed run", { ...ok, "actions/workflows/ci.yml/runs": "7 completed failure" }],
    ["a run still going", { ...ok, "actions/workflows/ci.yml/runs": "7 in_progress null" }],
    ["no run", { ...ok, "actions/workflows/ci.yml/runs": "null null null" }],
    ["a skipped job in a green run", { ...ok, "actions/runs/7/jobs": `${JOBS}\nskipped Coverage shard` }],
    ["a cancelled job", { ...ok, "actions/runs/7/jobs": `${JOBS}\ncancelled Unit tests` }],
    ["a run without jobs", { ...ok, "actions/runs/7/jobs": "" }],
    ["nothing readable", {}],
    ["an unreadable tree", without(`git/commits/${A40}`)],
    ["unreadable runs", without("actions/workflows/ci.yml/runs")],
    ["unreadable jobs", without("actions/runs/7/jobs")],
  ])("says false on %s, so the shards run", (_n, answers) => {
    expect(withGh("same-tree.sh", [A40, "ci.yml"], answers)).toEqual({ out: "same=false", status: 0 });
  });
  it("refuses a call without a commit or a workflow", () => {
    expect(withGh("same-tree.sh", ["main", "ci.yml"], ok).status).toBe(2);
    expect(withGh("same-tree.sh", [A40, "../ci"], ok).status).toBe(2);
  });
});

/** The steps of the night that judge the code: one of them red is a finding, which stops a release. */
const JUDGING = ["Every mutant of the shard", "Every mutant of the list was killed, in this run or in the one it repeats"];

/** Each step of a night is a judging one, or has a name that scripts/night.sh knows as no finding (its BROKEN, read from it). */
export function stepFaults(texts: readonly string[], script: string): string[] {
  const reportStep = /^REPORT_STEP='(.+)'$/m.exec(script)?.[1];
  const pattern = /^BROKEN="(.+)"$/m.exec(script)?.[1];
  if (reportStep === undefined || pattern === undefined) return ["scripts/night.sh does not say which steps are no finding"];
  const broken = new RegExp(pattern.replace("$REPORT_STEP", () => reportStep).replaceAll("\\$", () => "$"));
  const faults: string[] = [];
  const judged = new Set<string>();
  for (const step of texts.flatMap((t) => t.split(/^ {6}- /m).slice(1))) {
    const uses = /^(?: {8})?uses: (\S+)/m.exec(step)?.[1];
    // GitHub calls an action without a name "Run <action>"; a command without one is never known.
    const name = /^(?: {8})?name: (.+)$/m.exec(step)?.[1] ?? (uses === undefined ? "" : `Run ${uses}`);
    if (JUDGING.includes(name) && uses === undefined) judged.add(name);
    else if (!broken.test(name)) faults.push(`the step '${name}' neither judges nor says that it does not`);
  }
  for (const name of JUDGING) if (!judged.has(name)) faults.push(`no step '${name}' judges`);
  return faults;
}

/** Every mutant once a night: by one schedule and by hand, as scripts/night.sh says, its red reported by the one job that may write. */
export function nightFaults(wf: (name: string) => string): string[] {
  const faults: string[] = [];
  const night = wf("mutation-nightly.yml");
  if (!night.includes('\non:\n  schedule:\n    - cron: "37 23 * 1-3,11,12 *" # UTC, November to March\n    - cron: "37 22 * 4-10 *" # UTC, April to October\n  workflow_dispatch:\n    inputs:\n      repeat:\n')) faults.push("it does not run once a night and by hand alone");
  if (!night.includes("\nconcurrency:\n  group: mutation-nightly\n  cancel-in-progress: false\n")) faults.push("a night may be cut by the next");
  if (!job(night, "question").includes('\n        run: scripts/night.sh plan mutants | tee -a "$GITHUB_OUTPUT"\n')) faults.push("it does not ask what there is to judge");
  if (!job(night, "mutants").includes("\n    needs: question\n    if: contains(needs.question.outputs.parts, '\"mutants\"')\n") || !job(night, "mutants").includes("\n    uses: ./.github/workflows/mutation.yml\n    with:\n      repeat: ${{ inputs.repeat }}\n      from: ${{ needs.question.outputs.from }}\n")) faults.push("it does not judge every mutant when it must");
  const report = job(night, "report");
  if (!report.includes("\n    needs: [question, mutants]\n    if: ${{ always() && github.ref == 'refs/heads/main' }}\n") || !report.includes("\n        run: scripts/night.sh report\n") || !report.includes(" mutants=${{ needs.mutants.result }}\n")) faults.push("a red night opens no issue");
  if ((night.match(/: write/g) ?? []).length !== 2 || !permissions(report).includes("issues: write") || !permissions(report).includes("actions: write")) faults.push("more than the report may write");
  if (!job(wf("release.yml"), "gate").includes("\n        if: steps.tag.outputs.publish == 'true'\n        env:\n          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n          GH_REPO: ${{ github.repository }}\n        run: scripts/night.sh clear\n")) faults.push("the release gate does not refuse over a red night");
  const tag = job(wf("release-please.yml"), "tag");
  const at = tag.indexOf("\n        run: scripts/night.sh clear\n");
  if (at < 0 || at > tag.indexOf("- name: Create the annotated tag")) faults.push("the tag is made over a red night");
  for (const n of workflows) if (/gh workflow run mutation/.test(wf(n).replace(/^ *#.*$/gm, ""))) faults.push(`${n} starts the run of every mutant`);
  return faults;
}

describe("mutation-nightly.yml", () => {
  const wf = (n: string): string => readFileSync(join(WF, n), "utf8");
  it("judges every mutant once a night, reports a red one, and no other workflow starts it", () => {
    expect(nightFaults(wf)).toEqual([]);
    const plant = (name: string, from: string, to: string): string[] => {
      expect(wf(name), from).toContain(from);
      return nightFaults((n) => (n === name ? wf(n).replace(from, () => to) : wf(n)));
    };
    const N = "mutation-nightly.yml";
    expect(plant(N, "* 4-10 *", "* * *")).toEqual(["it does not run once a night and by hand alone"]);
    expect(plant(N, "cancel-in-progress: false", "cancel-in-progress: true")).toEqual(["a night may be cut by the next"]);
    expect(plant(N, "night.sh plan mutants", "night.sh plan others")).toEqual(["it does not ask what there is to judge"]);
    expect(plant(N, "      from: ${{ needs.question.outputs.from }}\n", "")).toEqual(["it does not judge every mutant when it must"]);
    // A cancelled night is told of too.
    for (const other of ["success()", "!cancelled()"]) expect(plant(N, "always() && github.ref", `${other} && github.ref`)).toEqual(["a red night opens no issue"]);
    expect(plant(N, "night.sh report", "night.sh clear")).toEqual(["a red night opens no issue"]);
    expect(plant(N, "      checks: read #", "      checks: write #")).toEqual(["more than the report may write"]);
    expect(plant("release.yml", "night.sh clear\n", "night.sh plan\n")).toEqual(["the release gate does not refuse over a red night"]);
    expect(plant("release-please.yml", "run: scripts/night.sh clear\n", "run: true\n")).toEqual(["the tag is made over a red night"]);
    expect(plant("release.yml", "\n  release-page:\n", '\n  full:\n    steps:\n      - run: gh workflow run mutation-nightly.yml --ref "$TAG"\n  release-page:\n')).toEqual(["release.yml starts the run of every mutant"]);
  });
  it("every step judges the code, or has a name by which its failure is no finding", () => {
    const night = wf("mutation-nightly.yml");
    const script = readFileSync(join(REPO, "scripts", "night.sh"), "utf8");
    expect(stepFaults([night, mutation], script)).toEqual([]);
    const plant = (from: string, to: string): string[] => {
      expect(mutation, from).toContain(from);
      return stepFaults([night, mutation.replace(from, () => to)], script);
    };
    expect(plant("- name: Prepare the list of the mutants to judge\n", "- name: The mutants to judge\n")).toEqual(["the step 'The mutants to judge' neither judges nor says that it does not"]);
    expect(plant("- name: Prepare the shard's", "- name: The shard's")).toEqual(["the step 'The shard's measured costs for the next cost file' neither judges nor says that it does not"]);
    expect(plant("- name: Every mutant of the shard\n", "- name: Prepare every mutant of the shard\n")).toEqual(["no step 'Every mutant of the shard' judges"]);
    expect(plant("      - name: Pull psql 16\n        run:", "      - run:")).toEqual(["the step '' neither judges nor says that it does not"]);
    expect(stepFaults([night, mutation], "")).toEqual(["scripts/night.sh does not say which steps are no finding"]);
  });
  it("its script passes its self-test", () => {
    const out = execFileSync("bash", [join(REPO, "scripts", "night.test.sh")], { encoding: "utf8" });
    expect(out).toMatch(/^night\.test\.sh: \d+ passed, 0 failed\n$/);
    // about a hundred cases, each one a shell of its own: 7 s on a laptop; the 2 s of a unit test do not fit.
  }, 60_000);
});

describe("scripts/again.sh", () => {
  it("asks an outside service again: its self-test passes", () => {
    const out = execFileSync("bash", [join(REPO, "scripts", "again.test.sh")], { encoding: "utf8" });
    expect(out).toMatch(/^again\.test\.sh: \d+ passed, 0 failed\n$/);
  });
  it("is what every workflow asks the registry, the signing service and the package mirror with", () => {
    const once = /^ +(?:run: )?(?:cosign (?:sign|attest|verify)|gh attestation verify|docker pull|docker buildx imagetools create|sudo apt-get)[^\n]*/gm;
    for (const n of workflows) expect(readFileSync(join(WF, n), "utf8").match(once), n).toBeNull();
    expect("        run: docker pull x\n".match(once)).not.toBeNull();
  });
});

describe("scripts/jobs-passed.sh", () => {
  const names = (n: string): string[] => jobNames(readFileSync(join(WF, n), "utf8"));
  const CI = names("ci.yml").filter((x) => x !== "Tree tested already" && x !== "Coverage shard");
  const SEC = names("security.yml").filter((x) => x !== "Dependency review");
  const list = (js: string[]): string => js.map((j) => `success ${j}`).join("\n");
  const ok: Record<string, string> = {
    "actions/workflows/ci.yml/runs": "7",
    "actions/workflows/security.yml/runs": "8",
    "actions/runs/7/jobs": `skipped Coverage shard\n${list(CI)}`,
    "actions/runs/8/jobs": `skipped Dependency review\n${list(SEC)}`,
  };
  it("passes when every required job ran green", () => {
    expect(withGh("jobs-passed.sh", [A40], ok).status).toBe(0);
  });
  it("asks for every job of CI and Security that a push cannot spare", () => {
    for (const [run, js] of [["7", CI], ["8", SEC]] as const)
      for (const j of js) {
        const key = `actions/runs/${run}/jobs`;
        for (const bad of ["skipped", "cancelled", "failure"]) expect(withGh("jobs-passed.sh", [A40], { ...ok, [key]: (ok[key] ?? "").replace(`success ${j}`, `${bad} ${j}`) }).status, `${bad} ${j}`).toBe(1);
        expect(withGh("jobs-passed.sh", [A40], { ...ok, [key]: list(js.filter((x) => x !== j)) }).status, `no ${j}`).toBe(1);
      }
  }, 30_000);
  it("refuses what it cannot read, and a call without a commit", () => {
    expect(withGh("jobs-passed.sh", [A40], {}).status).toBe(1);
    expect(withGh("jobs-passed.sh", ["main"], ok).status).toBe(2);
  });
});

describe("the release's checkouts and concurrency", () => {
  const release = readFileSync(join(WF, "release.yml"), "utf8");
  it("publish, verify and tag build from the gate's commit; the gate pins the tag to github.sha", () => {
    expect(checkoutFaults(release)).toEqual([]);
  });
  it("a checkout of the tag ref, a missing sha check or a per-tag group goes red", () => {
    const tagRef = release.replace("          ref: ${{ needs.gate.outputs.commit }}\n          persist-credentials: false\n", "          ref: refs/tags/${{ env.TAG }}\n          persist-credentials: false\n");
    expect(checkoutFaults(tagRef)).toEqual(["publish does not check out the gate's commit", "publish checks out the tag ref"]);
    expect(checkoutFaults(release.replace(/ {10}\[\[ \$commit == "\$GITHUB_SHA" \]\][^\n]*\n/, ""))).toEqual(["the gate does not refuse a tag that has moved off github.sha"]);
    expect(checkoutFaults(release.replace("  group: release\n", "  group: release-${{ github.ref_name }}\n"))).toEqual(["releases are not serialised in one group"]);
  });
});

describe("the release-please path", () => {
  const wf = (n: string): string => readFileSync(join(WF, n), "utf8");
  it("release.yml binds every run to its tag and the tag to github.sha", () => {
    expect(bindingFaults(release)).toEqual([]);
  });
  it("release-please.yml gates, tags and starts the release on the tag as it says", () => {
    expect(releasePleaseFaults(releasePlease, wf)).toEqual([]);
  });
  it("the release page is published last, with the digest and the verify commands", () => {
    expect(releasePageFaults(release)).toEqual([]);
  });
  it("a planted break of a binding goes red", () => {
    const cut = (re: RegExp): string => release.replace(re, "");
    expect(bindingFaults(release.replace("TAG: ${{ github.ref_name }}", "TAG: ${{ inputs.tag || github.ref_name }}"))).toEqual(["the tag is not the ref the run is on"]);
    const refStep = /( {6}# First, before anything[^]*?)( {6}- name: The run is on its tag\n[^]*?--ref vX\.Y\.Z\)"; exit 1; }\n)/;
    expect(refStep.test(release)).toBe(true);
    expect(bindingFaults(release.replace(refStep, "$1"))).toEqual(["the gate's first step does not refuse a run that is not on its tag"]);
    expect(bindingFaults(release.replace(GATE_REF_ERROR, "::error::not on a tag"))).toEqual(["the gate's first step does not refuse a run that is not on its tag"]);
    // After the checkout, a branch run would fail on a missing tag ref first, with checkout's message instead of the gate's.
    const checkout = /( {6}- uses: actions\/checkout@\S+ # v[\d.]+\n {8}with:\n {10}ref: refs\/tags\/\$\{\{ env\.TAG \}\}\n(?: {10}.*\n)+)/;
    const moved = release.replace(refStep, "$1").replace(checkout, (c) => c + (refStep.exec(release)?.[2] ?? ""));
    expect(moved).not.toBe(release);
    expect(bindingFaults(moved)).toEqual(["the gate's first step does not refuse a run that is not on its tag"]);
    expect(bindingFaults(release.replace("[[ $GITHUB_EVENT_NAME == push ]] || {", "true || {"))).toEqual(["a non-vX.Y.Z tag is a quiet no-op however the run started"]);
    expect(bindingFaults(cut(/ {10}if page=\$\(gh api[^]*? {10}fi\n/))).toEqual(["a published release page is not refused"]);
    expect(bindingFaults(cut(/ {10}\[\[ \$commit == "\$GITHUB_SHA" \]\][^\n]*\n/))).toEqual(["the gate says publish before it has bound the commit"]);
  });
  it("a planted break of release-please.yml goes red", () => {
    const rp = releasePlease;
    expect(releasePleaseFaults(rp.replace("workflows: [CI, Security]", "workflows: [CI]"), wf)).toEqual(["it does not follow CI and Security on main"]);
    expect(releasePleaseFaults(rp, (n) => (n === "security.yml" ? wf(n).replace("\nname: Security\n", "\nname: Security scans\n") : wf(n)))).toEqual(["it does not follow CI and Security on main"]);
    expect(releasePleaseFaults(rp.replace(" && github.event.workflow_run.event == 'push'", ""), wf)).toEqual(["a run that did not succeed on a push to this repository is followed"]);
    expect(releasePleaseFaults(rp.replace("    if: needs.ready.outputs.ready == 'true'\n", ""), wf)).toEqual(["release-please runs before CI and Security both passed"]);
    expect(releasePleaseFaults(rp.replace(/ {10}\[\[ \$TAG =~[^\n]*\n/, ""), wf)).toEqual(["a tag that is not vX.Y.Z is not refused"]);
    expect(releasePleaseFaults(rp.replace(/ {6}- name: CI and Security passed on the release commit\n[^]*?< "\$RUNNER_TEMP\/runs\.json"\n/, ""), wf)).toEqual(["the tag is created before CI is checked on the release commit"]);
    expect(releasePleaseFaults(rp.replace(/ {10}if out=\$\(gh api "repos\/\$GH_REPO\/git\/ref\/tags\/\$TAG"[^]*? {10}fi\n/, ""), wf)).toEqual(["an existing tag is not refused"]);
    expect(releasePleaseFaults(rp.replace('-f object="$SHA"', '-f object="$GITHUB_SHA"'), wf)).toEqual(["the tag is not an annotated tag on the release commit"]);
    expect(releasePleaseFaults(rp.replace('gh workflow run release.yml --ref "$TAG"', "gh workflow run release.yml"), wf)).toEqual(["release.yml is not started on the tag"]);
    expect(releasePleaseFaults(rp.replace('gh workflow run release.yml --ref "$TAG"', 'gh workflow run release.yml --ref main'), wf)).toEqual(["release.yml is not started on the tag"]);
    const dispatchLine = '          gh workflow run release.yml --ref "$TAG"\n';
    const early = rp.replace(dispatchLine, "").replace('          if out=$(gh api "repos/$GH_REPO/git/ref/tags/$TAG"', `${dispatchLine}          if out=$(gh api "repos/$GH_REPO/git/ref/tags/$TAG"`);
    expect(releasePleaseFaults(early, wf)).toEqual(["release.yml is started before the tag is read back"]);
    expect(releasePleaseFaults(rp.replace(/ {12}\(\( SECONDS < deadline \)\)[^\n]*\n/, ""), wf)).toEqual(["the release run is not found within a bounded wait"]);
    expect(releasePleaseFaults(rp.replace("              in_progress) break ;;\n", "              in_progress|queued|pending) break ;;\n"), wf)).toEqual(["a release run that never started, or was cancelled, is accepted"]);
    expect(releasePleaseFaults(rp.replace("[[ $conclusion != cancelled ]] || {", "true || {"), wf)).toEqual(["a release run that never started, or was cancelled, is accepted"]);
    expect(releasePleaseFaults(rp.replace(' || found=""\n', "\n"), wf)).toEqual(["a failed read of the release runs ends the wait instead of being retried"]);
    // The v0.1.1 defect: one action call both drafted the release and built the next pull request from bootstrap-sha.
    expect(releasePleaseFaults(rp.replace("          skip-github-pull-request: true\n", ""), wf)).toEqual(["the release pull request is built in the run that drafts a release"]);
    expect(releasePleaseFaults(rp.replace("        if: steps.tagged.outputs.tagged == 'true'\n", ""), wf)).toEqual(["the release pull request is built before the released version is tagged"]);
    expect(releasePleaseFaults(rp.replace("          skip-github-release: true\n", ""), wf)).toEqual(["the release pull request is built before the released version is tagged"]);
    expect(releasePleaseFaults(rp.replace("pr: ${{ steps.pr.outputs.pr }}", "pr: ${{ steps.rp.outputs.pr }}"), wf)).toEqual(["the release pull request is built before the released version is tagged"]);
    expect(releasePleaseFaults(rp.replace('/git/ref/tags/v$v"', '/git/ref/tags/v0.1.0"'), wf)).toEqual(["the released version's tag is not checked before the pull request"]);
    const refreshStep = /\n {6}- name: Build the next release pull request[^\n]*\n[^]*?--ref main[^\n]*\n/.exec(rp)?.[0] ?? "";
    expect(refreshStep).toContain("release-please.yml --ref main ||");
    expect(releasePleaseFaults(rp.replace(refreshStep, "\n"), wf)).toEqual(["the release pull request is not rebuilt once the tag exists"]);
    // Started before release.yml, a failed refresh would stop the tag job after the tag exists and before the release started.
    const startRelease = "\n      - name: Start release.yml on the tag, and see its run start\n";
    expect(releasePleaseFaults(rp.replace(refreshStep, "\n").replace(startRelease, refreshStep + startRelease.slice(1)), wf)).toEqual(["release-please is started again before release.yml is started on the tag"]);
    expect(releasePleaseFaults(rp.replace(' || echo "::warning::could not start release-please again; the next push to main builds the release pull request"', ""), wf)).toEqual(["a failed start of release-please fails the tag job after the release has started"]);
    const tagNeeds = "\n  tag:\n    name: Annotated tag\n    needs: release-please\n";
    expect(rp).toContain(tagNeeds);
    expect(releasePleaseFaults(rp.replace(tagNeeds, "\n  tag:\n    name: Annotated tag\n    needs: [release-please, approve]\n"), wf)).toEqual(["the tag job does not depend on the release-please action alone", "the tag job waits for the approval (in approve)"]);
    // The approval folded back into the release-please job: the tag job then waits for it.
    const approveSteps = job(rp, "approve").slice(job(rp, "approve").indexOf("    steps:\n") + "    steps:\n".length);
    const folded = rp.replace(job(rp, "approve"), "").replace("          skip-github-pull-request: true\n", `          skip-github-pull-request: true\n${approveSteps}`);
    expect(releasePleaseFaults(folded, wf)).toEqual(["the tag job waits for the approval (in release-please)", "the approval is not its own job after release-please"]);
    const appr = job(rp, "approve");
    expect(releasePleaseFaults(rp.replace(appr, appr.replace("persist-credentials: false", "persist-credentials: true")), wf)).toEqual(["approve keeps the checkout's credentials"]);
    expect(releasePleaseFaults(rp.replace(appr, appr.replace("    if: needs.release-please.outputs.pr != ''\n", "")), wf)).toEqual(["the approval is not its own job after release-please"]);
    expect(releasePleaseFaults(rp.replace("&head_sha=$SHA&", "&"), wf)).toEqual(["the release run is not found within a bounded wait"]);
    expect(releasePleaseFaults(`${rp}\n  release:\n    needs: tag\n    uses: ./.github/workflows/release.yml\n`, wf)).toEqual(["release.yml is called rather than started on the tag"]);
    expect(releasePleaseFaults(rp.replace("  group: release-please\n", "  group: release-please-${{ github.run_id }}\n"), wf)).toEqual(["release-please runs are not serialised"]);
    const tagJob = job(rp, "tag");
    expect(releasePleaseFaults(rp.replace(tagJob, tagJob.replace("persist-credentials: false", "persist-credentials: true")), wf)).toEqual(["tag keeps the checkout's credentials"]);
  });
  it("a planted break of the release page goes red", () => {
    expect(releasePageFaults(release.replace("[[ $draft == true ]] || {", "true || {"))).toEqual(["a published release is edited"]);
    expect(releasePageFaults(release.replace(' -F "body=@$notes"', ""))).toEqual(["the draft is published without the notes"]);
    expect(releasePageFaults(release.replace(" --source-ref %s --source-digest %s", " --source-ref %s"))).toEqual(["the notes lack --source-ref %s --source-digest %s"]);
    expect(releasePageFaults(release.replace('grep -qF "$DIGEST"', "true"))).toEqual(["the published page is not read back"]);
    expect(releasePageFaults(release.replace(' -f make_latest="$HIGHEST"', ""))).toEqual(["the page is published without saying whether it is the latest"]);
  });
});

describe("release-please.yml creates the annotated tag and reads it back", () => {
  const SHA = "f".repeat(40);
  // The step's own shell text (its `run:` block), run behind a stub gh; `lag` read-backs of the new ref answer 404 first.
  const createStep = (): string => {
    const lines = releasePlease.split("\n");
    const at = lines.findIndex((l) => l.includes("- name: Create the annotated tag"));
    const run = lines.findIndex((l, i) => i > at && l.trim() === "run: |");
    expect(at).toBeGreaterThanOrEqual(0);
    const indent = (lines[run + 1] ?? "").search(/\S/u);
    const body: string[] = [];
    for (const l of lines.slice(run + 1)) {
      if (l.trim() !== "" && l.search(/\S/u) < indent) break;
      body.push(l.slice(indent));
    }
    return body.join("\n");
  };
  const runCreate = (lag: number, opts: { exists?: boolean; noise?: boolean } = {}): { status: number | null; out: string; calls: string } => {
    const dir = mkdtempSync(join(tmpdir(), "rp-create-"));
    writeFileSync(join(dir, "gh"), [
      "#!/usr/bin/env bash",
      `d="${dir}"`,
      'echo "$*" >> "$d/calls"',
      ...(opts.exists === true ? ['touch "$d/made"'] : []),
      ...(opts.noise === true ? ['echo "A new release of gh is available" >&2'] : []),
      'case "$*" in',
      '  *"-X POST"*git/tags*) echo obj1;;',
      '  *"-X POST"*git/refs*) touch "$d/made";;',
      '  *git/ref/tags*)',
      '    [ -e "$d/made" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }',
      '    n=$(cat "$d/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$d/n"',
      `    [ "$n" -ge ${String(lag)} ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }`,
      "    echo tag;;",
      `  *git/tags/obj1*) echo ${SHA};;`,
      "esac",
    ].join("\n"));
    try {
      chmodSync(join(dir, "gh"), 0o755);
      writeFileSync(join(dir, "step.sh"), createStep());
      const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}`, GH_REPO: "o/r", TAG: "v9.9.9", SHA, GITHUB_STEP_SUMMARY: join(dir, "summary"), READBACK_ATTEMPTS: "3", READBACK_PAUSE_S: "0" },
        encoding: "utf8",
      });
      const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "";
      return { status: r.status, out: r.stdout + r.stderr, calls };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("a new ref that answers 404 for a moment is read again, and the step passes (v0.44.0: one 404 failed it)", () => {
    expect(runCreate(0).status).toBe(0);
    const late = runCreate(2);
    expect(late.status, late.out).toBe(0);
    expect(late.out).toContain("read-back 1 of 3");
  });

  it("a ref still unread after every attempt fails the step, logging each answer and naming the last", () => {
    const r = runCreate(3);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("read-back 3 of 3: gh: Not Found (HTTP 404)");
    expect(r.out).toContain("is not an annotated tag (read back: gh: Not Found (HTTP 404))");
  });

  it("a notice gh writes to stderr beside a good answer does not refuse the tag", () => {
    const r = runCreate(0, { noise: true });
    expect(r.status, r.out).toBe(0);
  });

  it("a tag that exists already is refused and never moved: nothing is created", () => {
    const r = runCreate(0, { exists: true });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("exists already");
    expect(r.calls).not.toContain("-X POST");
  });

  it("the attempts and the pause are the step's named settings", () => {
    const step = releasePlease;
    expect(step).toMatch(/READBACK_ATTEMPTS: "\d+"/u);
    expect(step).toMatch(/READBACK_PAUSE_S: "\d+"/u);
  });
});

describe("the licences dependency review allows", () => {
  const security = readFileSync(join(WF, "security.yml"), "utf8");
  const lock = JSON.parse(readFileSync(join(REPO, "package-lock.json"), "utf8")) as { packages: Record<string, { license?: string }> };
  it("cover every licence in the tree, with allow-licenses", () => {
    expect(licenceFaults(security, lock)).toEqual([]);
  });
  it("a licence outside the list, or deny-licenses, goes red", () => {
    expect(licenceFaults(security, { packages: { "": {}, "node_modules/x": { license: "GPL-3.0-only" } } })).toEqual(["GPL-3.0-only is in the tree but not allowed"]);
    expect(licenceFaults(security.replace("allow-licenses:", "deny-licenses:"), lock)).toEqual(["dependency review uses the deprecated deny-licenses"]);
  });
});

describe("the runtime image", () => {
  const dockerfile = readFileSync(join(REPO, "Dockerfile"), "utf8");
  it("removes the base image's npm", () => {
    expect(runtimeFaults(dockerfile)).toEqual([]);
  });
  it("a planted removal goes red", () => {
    expect(runtimeFaults(dockerfile.replace(/ && rm -rf \/usr\/local\/lib\/node_modules\/npm[^\n]*\n/, ""))).toEqual(["the runtime stage still ships npm"]);
  });
});

describe("actionlint in the Lint job", () => {
  const ci = readFileSync(join(WF, "ci.yml"), "utf8");
  it("runs, pinned by digest", () => {
    expect(actionlintFaults(ci)).toEqual([]);
  });
  it("a planted removal, or a tag instead of the digest, goes red", () => {
    expect(actionlintFaults(ci.replace(/ {6}- name: actionlint\n[^\n]*\n/, ""))).toEqual(["the Lint job does not run actionlint pinned by digest"]);
    expect(actionlintFaults(ci.replace(/rhysd\/actionlint@sha256:[0-9a-f]{64}/, "rhysd/actionlint:1.7.7"))).toEqual(["the Lint job does not run actionlint pinned by digest"]);
  });
});

describe("the triggers SECURITY.md names", () => {
  const security = readFileSync(join(REPO, "SECURITY.md"), "utf8");
  const wf = (n: string): string => readFileSync(join(WF, n), "utf8");
  it("match the workflows", () => {
    expect(triggerFaults(security, wf)).toEqual([]);
  });
  it("a schedule, or a dependency review on every push, goes red", () => {
    const withSchedule = (n: string): string => (n === "ci.yml" ? wf(n).replace("\n  workflow_dispatch:\n", "\n  schedule:\n    - cron: \"0 3 * * 1\"\n  workflow_dispatch:\n") : wf(n));
    expect(triggerFaults(security, withSchedule)).toEqual(["ci.yml has a schedule"]);
    const everyPush = (n: string): string => (n === "security.yml" ? wf(n).replace("\n    if: github.event_name == 'pull_request'\n", "\n") : wf(n));
    expect(triggerFaults(security, everyPush)).toEqual(["dependency review is no longer pull-request only"]);
  });
});

describe("the checks docs/checks.md names", () => {
  const read = (n: string): string => readFileSync(join(WF, n), "utf8");
  const readme = readFileSync(join(REPO, "README.md"), "utf8");
  const checks = readFileSync(join(REPO, "docs", "checks.md"), "utf8");
  const expected = [
    ...jobNames(read("ci.yml")).map((j) => `CI | ${j}`),
    ...jobNames(read("security.yml")).map((j) => `Security | ${j}`),
    ...jobNames(read("scorecard.yml")).map((j) => `Scorecard | ${j}`),
    "Release | Release gate",
    ...jobNames(read("mutation.yml")).map((j) => `Mutation | ${j}`),
  ];

  it("the job names are pinned, so a renamed job is red here and in the document", () => {
    expect(expected).toEqual([
      "CI | Lint",
      "CI | Unit tests",
      "CI | Migration lint",
      "CI | Tree tested already",
      "CI | Coverage shard",
      "CI | Integration tests (PostGIS)",
      "CI | Image (build, scan, healthz)",
      "Security | CodeQL (TypeScript)",
      "Security | Dependency review",
      "Security | Secrets in history (gitleaks)",
      "Scorecard | Scorecard analysis",
      "Release | Release gate",
      "Mutation | Mutation plan",
      "Mutation | Mutation shard",
      "Mutation | Mutation check: mutants",
    ]);
    expect(jobNames(release).slice(0, 3)).toEqual(["Release gate", "Build, check, sign, attest, publish", "Verify the published image"]);
  });

  it("the Checks table lists exactly those jobs, in that order", () => {
    expect(listedChecks(checks)).toEqual(expected);
  });

  it("a renamed job makes the document stale (the comparison can say no)", () => {
    const renamed = read("ci.yml").replace("    name: Unit tests\n", "    name: Unit\n");
    expect(jobNames(renamed)).toContain("Unit");
    expect(listedChecks(checks).slice(0, 6)).not.toEqual(jobNames(renamed).map((j) => `CI | ${j}`));
  });

  it("the document names the coverage thresholds the config enforces", () => {
    const config = readFileSync(join(REPO, "vitest.coverage.config.ts"), "utf8");
    for (const k of ["lines", "branches", "functions", "statements"]) {
      const v = THRESHOLD(k).exec(config.slice(config.indexOf("thresholds:")))?.[1];
      expect(checks, k).toContain(`${k} ${v ?? "?"}`);
    }
  });

  it("the coverage badge shows the lines threshold, and the last measurement when one is on disk", () => {
    const config = readFileSync(join(REPO, "vitest.coverage.config.ts"), "utf8");
    const lines = THRESHOLD("lines").exec(config.slice(config.indexOf("thresholds:")))?.[1];
    expect(badgeLines(readme)).toBe(Number(lines));
    const summary = join(REPO, "coverage", "coverage-summary.json");
    // CI checks the fresh measurement after the run (the step "Coverage badge matches the measurement").
    if (existsSync(summary)) expect(badgeFault(readme, readTotals(readFileSync(summary, "utf8")))).toBeNull();
  });
});

describe("the coverage gate", () => {
  const ci = readFileSync(join(WF, "ci.yml"), "utf8");
  const config = readFileSync(join(REPO, "vitest.coverage.config.ts"), "utf8");

  it("CI runs coverage in the Integration tests (PostGIS) job, writes the summary and uploads the report", () => {
    expect(coverageFaults(ci)).toEqual([]);
  });

  it("the four thresholds are set and above zero", () => {
    expect(thresholdFaults(config)).toEqual([]);
  });

  it("the package runs both layers through the coverage config", () => {
    const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
    expect(pkg.scripts["coverage"]).toBe("vitest run --config vitest.coverage.config.ts --coverage");
    expect(shardScriptFaults(pkg.scripts)).toEqual([]);
    expect(pkg.devDependencies["@vitest/coverage-v8"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(config).toContain('{ extends: "./vitest.config.ts", test: { name: "unit" } }');
    expect(config).toContain('{ extends: "./vitest.db.config.ts", test: { name: "db" } }');
    expect(config).toContain('reporter: ["text-summary", "lcov", "json-summary"]');
  });

  it("a planted removal goes red", () => {
    expect(coverageFaults(ci.replace('        run: npm run coverage:shard -- --shard "$SHARD/5"\n', "        run: npm run test:db\n"))).toEqual([
      "the shard job does not run its shard of npm run coverage:shard",
      "the coverage jobs still run plain test:db",
    ]);
    expect(coverageFaults(ci.replace("        shard: [1, 2, 3, 4, 5]\n", "        shard: [1, 2, 3]\n"))).toEqual(["the coverage shards are not the five of the matrix"]);
    expect(coverageFaults(ci.replace(/(\n {2}coverage-shards:\n[^]*?)\n {4}timeout-minutes: 15\n/, "$1\n    timeout-minutes: 30\n"))).toEqual(["a coverage shard may run past 15 minutes"]);
    expect(coverageFaults(ci.replace("          include-hidden-files: true\n", ""))).toEqual(["a shard's blob is not uploaded"]);
    expect(coverageFaults(ci.replace("    needs: [tree, coverage-shards]\n    if: ${{ always() }}\n", "    needs: [tree, coverage-shards]\n"))).toEqual(["the fan-in can be skipped when a shard fails or the run is cancelled"]);
    expect(coverageFaults(ci.replace("    needs: [tree, coverage-shards]\n    if: ${{ always() }}\n", "    needs: [tree, coverage-shards]\n    if: ${{ !cancelled() }}\n"))).toEqual(["the fan-in can be skipped when a shard fails or the run is cancelled"]);
    expect(coverageFaults(ci.replace("[[ $SHARDS == success ]] ||", "true ||"))).toEqual(["the fan-in does not fail on a shard that did not finish green"]);
    expect(coverageFaults(ci.replace("          merge-multiple: true\n", ""))).toEqual(["the fan-in does not download every shard's blob"]);
    expect(coverageFaults(ci.replace("(( n == 5 ))", "(( n > 0 ))"))).toEqual(["the fan-in does not count the five blobs"]);
    expect(coverageFaults(ci.replace("blob-*-5.json", "blob-*-4.json"))).toEqual(["the fan-in does not count the five blobs"]);
    expect(coverageFaults(ci.replace("        run: npm run coverage:merge\n", "        run: npm run coverage\n"))).toEqual(["the integration job does not run npm run coverage:merge"]);
    expect(coverageFaults(ci.replace("        run: npm run coverage:schema\n", "        run: true\n"))).toEqual(["the integration job does not run the schema coverage gate"]);
    expect(coverageFaults(ci.replace(/ {6}- name: Upload the coverage report\n[^]*?retention-days: 14\n/, ""))).toEqual(["the coverage directory is not uploaded"]);
    expect(coverageFaults(ci.replace("          POSTGRES_PASSWORD: ci\n", "          POSTGRES_PASSWORD: ci\n          POSTGRES_DB: viafrei_empty\n").replace(/ {6}- name: An empty database\n[^]*?create database viafrei_empty'\n/, ""))).toEqual([
      "the shard database is the image's POSTGRES_DB, not a plain create database",
      "the shard job does not make its database with a plain create database",
    ]);
    expect(coverageFaults(ci.replace(/ {6}- name: Coverage summary\n[^]*?GITHUB_STEP_SUMMARY"\n/, ""))).toEqual(["no coverage summary in the job summary"]);
    expect(thresholdFaults(config.replace(/\n\s+branches: [\d.]+,\n/, "\n"))).toEqual(["branches: no threshold"]);
    expect(thresholdFaults(config.replace(/(\n\s+lines: )[\d.]+,/, "$10,"))).toEqual(["lines: threshold 0 is not above zero"]);
    expect(thresholdFaults(config.replace("thresholds:", "limits:"))).toHaveLength(4);
    expect(coverageFaults(ci.replace(/ {6}- name: Coverage badge matches the measurement\n[^]*?coverage-summary\.json\n/, ""))).toEqual(["the coverage badge is not compared with the measurement"]);
    const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(shardScriptFaults({ ...pkg.scripts, "coverage:shard": pkg.scripts["coverage:shard"]?.replace(" --reporter=blob", "") ?? "" })).toEqual(["coverage:shard is not the coverage run with a blob and no threshold of its own"]);
    expect(shardScriptFaults({ ...pkg.scripts, "coverage:merge": `${pkg.scripts["coverage:merge"] ?? ""} --coverage.thresholds.lines=0` })).toEqual(["coverage:merge does not merge the blobs under the config's thresholds"]);
  });

  it("every coverage ignore in src carries its reason on the line above", () => {
    const missing: string[] = [];
    let n = 0;
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".ts")) {
          const lines = readFileSync(p, "utf8").split("\n");
          lines.forEach((l, i) => {
            if (!/v8 ignore|c8 ignore|istanbul ignore/.test(l)) return;
            n += 1;
            if (!/^\s*\/\/ \S.{20,}/.test(lines[i - 1] ?? "")) missing.push(`${p.slice(REPO.length + 1)}:${String(i + 1)}`);
          });
        }
      }
    };
    walk(join(REPO, "src"));
    expect(missing).toEqual([]);
    expect(n).toBe(3);
  });
});

/** Every image pinned by digest in the sources, by name. */
export function pinnedImages(sources: readonly string[]): Set<string> {
  const images = new Set<string>();
  for (const text of sources) {
    for (const line of text.split("\n")) {
      if (/^\s*(?:-\s+)?uses:/.test(line)) continue;
      // Any reference pinned by digest, with or without a namespace and a tag:
      // `org/tool:1.0@sha256:…`, `alpine@sha256:…`, `node:22@sha256:…`, and the
      // default of `${VAR:-image@sha256:…}`; never inside a `$name` or `oci://`.
      for (const m of line.matchAll(/(?:(?<![\w./:@${-])|(?<=:-))((?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*)(?::[\w.-]+)?@sha256:[0-9a-f]{64}/g)) images.add(m[1] ?? "");
    }
  }
  return images;
}

/** The images listed in SECURITY.md's hand-bumped table. */
export function listedImages(security: string): Set<string> {
  return new Set([...security.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1] ?? ""));
}

/**
 * Dependabot's TypeScript bound must be typescript-eslint's: the `versions`
 * ignore for typescript is ">=<upper bound>" of the peer range every
 * typescript-eslint package in the lock declares for typescript.
 */
export function typescriptBoundFaults(dependabot: string, lock: string): string[] {
  const m = /- dependency-name: typescript\n\s+versions: \[">=([0-9.]+)"\]/.exec(dependabot);
  if (m === null) return ['.github/dependabot.yml has no `versions: [">=X.Y.Z"]` ignore for typescript'];
  const bound = m[1];
  const packages = (JSON.parse(lock) as { packages: Record<string, { version?: string; peerDependencies?: Record<string, string> }> }).packages;
  const faults: string[] = [];
  let seen = 0;
  for (const [path, p] of Object.entries(packages)) {
    if (!/^node_modules\/(?:typescript-eslint|@typescript-eslint\/[^/]+)$/.test(path)) continue;
    const range = p.peerDependencies?.["typescript"];
    if (range === undefined) continue;
    seen++;
    const upper = /<([0-9.]+)\s*$/.exec(range)?.[1];
    if (upper !== bound) faults.push(`${path} accepts typescript "${range}", but dependabot.yml ignores ">=${bound ?? ""}"`);
  }
  if (seen === 0) faults.push("no typescript-eslint package in package-lock.json declares a typescript peer range");
  return faults;
}

/** What in .github/dependabot.yml would let its pull requests take the machines from our own work. */
export function dependabotFaults(text: string): string[] {
  const entries = text.split(/^ {2}- (?=package-ecosystem: )/mu).slice(1);
  if (entries.length === 0) return ["it watches nothing"];
  return entries.flatMap((e) => {
    const name = /^package-ecosystem: (\S+)/u.exec(e)?.[1] ?? "?";
    const faults: string[] = [];
    if (!/^ {4}rebase-strategy: disabled$/mu.test(e)) faults.push(`${name}: every merge restarts its pull requests`);
    if (!/^ {6}time: "2[23]:\d\d"\n {6}timezone: Europe\/Berlin$/mu.test(e)) faults.push(`${name}: it does not run in its slot at night`);
    if (!/^ {4}open-pull-requests-limit: [0-3]\b/mu.test(e)) faults.push(`${name}: more than three of its pull requests may be open`);
    if (name === "npm" && !/^ {8}patterns: \["vitest", "@vitest\/\*"\]$/mu.test(e)) faults.push(`${name}: a new major of the test runner comes without its coverage part`);
    if (!/^ {8}applies-to: security-updates\n {8}patterns: \["\*"\]$/mu.test(e)) faults.push(`${name}: each security update is a pull request of its own`);
    if (name === "github-actions" && !/^ {8}patterns: \["github\/codeql-action\*"\]$/mu.test(e)) faults.push(`${name}: the parts of CodeQL come one by one, and each alone is red`);
    return faults;
  });
}

describe("dependabot.yml", () => {
  it("takes no machine from our own work", () => {
    const text = readFileSync(join(REPO, ".github", "dependabot.yml"), "utf8");
    expect(dependabotFaults(text)).toEqual([]);
    expect(dependabotFaults("version: 2\nupdates: []\n")).toEqual(["it watches nothing"]);
    for (const [from, to, said] of [
      ["    rebase-strategy: disabled\n", "", "npm: every merge restarts its pull requests"],
      ["time: \"22:", "time: \"12:", "npm: it does not run in its slot at night"],
      ["open-pull-requests-limit: 3", "open-pull-requests-limit: 5", "npm: more than three of its pull requests may be open"],
      ['patterns: ["vitest", "@vitest/*"]', 'patterns: ["vitest"]', "npm: a new major of the test runner comes without its coverage part"],
      ["applies-to: security-updates", "applies-to: version-updates", "npm: each security update is a pull request of its own"],
      ['patterns: ["github/codeql-action*"]', 'patterns: ["github/codeql-action/init"]', "github-actions: the parts of CodeQL come one by one, and each alone is red"],
    ] as const) {
      expect(text, from).toContain(from);
      expect(dependabotFaults(text.replace(from, () => to))).toEqual([said]);
    }
  });
});

describe("the TypeScript bound in dependabot.yml", () => {
  const dependabot = readFileSync(join(REPO, ".github", "dependabot.yml"), "utf8");
  const lock = readFileSync(join(REPO, "package-lock.json"), "utf8");
  it("is the upper bound of typescript-eslint's peer range in the lock", () => {
    expect(typescriptBoundFaults(dependabot, lock)).toEqual([]);
  });
  it("goes red when typescript-eslint widens its range and the bound stays", () => {
    const wider = lock.replaceAll('"typescript": ">=4.8.4 <6.1.0"', '"typescript": ">=4.8.4 <7.1.0"');
    expect(wider).not.toBe(lock);
    expect(typescriptBoundFaults(dependabot, wider)).toContain('node_modules/typescript-eslint accepts typescript ">=4.8.4 <7.1.0", but dependabot.yml ignores ">=6.1.0"');
  });
  it("goes red when the bound moves alone, or the ignore is gone", () => {
    expect(typescriptBoundFaults(dependabot.replace('[">=6.1.0"]', '[">=7.0.0"]'), lock)).toContain(
      'node_modules/typescript-eslint accepts typescript ">=4.8.4 <6.1.0", but dependabot.yml ignores ">=7.0.0"',
    );
    expect(typescriptBoundFaults(dependabot.replace(/versions: \[[^\]]*\]/, 'update-types: ["version-update:semver-major"]'), lock)).toEqual([
      '.github/dependabot.yml has no `versions: [">=X.Y.Z"]` ignore for typescript',
    ]);
  });
  it("goes red when the lock carries no typescript-eslint peer range at all", () => {
    expect(typescriptBoundFaults(dependabot, JSON.stringify({ packages: {} }))).toEqual(["no typescript-eslint package in package-lock.json declares a typescript peer range"]);
  });
});

/** Every image pinned by digest in a workflow's run:/service lines or a script, against SECURITY.md's hand-bumped list. */
export function pinnedImageFaults(security: string, sources: readonly string[]): string[] {
  const images = pinnedImages(sources);
  const listed = listedImages(security);
  return [...images].filter((i) => !listed.has(i)).sort().map((i) => `${i} is pinned by hand but not listed in SECURITY.md`);
}

describe("the images bumped by hand", () => {
  const security = readFileSync(join(REPO, "SECURITY.md"), "utf8");
  const sources = [
    ...["ci.yml", "security.yml", "release.yml", "mutation.yml", "scorecard.yml"].map((n) => readFileSync(join(WF, n), "utf8")),
    // The tracked scripts only: a local, untracked helper is not part of this repository.
    ...execFileSync("git", ["ls-files", "scripts/*.sh"], { cwd: REPO, encoding: "utf8" }).split("\n").filter((n) => n !== "").map((n) => readFileSync(join(REPO, n), "utf8")),
  ];
  it("are all listed in SECURITY.md, and the list is exactly what the scan sees (five of them)", () => {
    expect(pinnedImageFaults(security, sources)).toEqual([]);
    const scanned = [...pinnedImages(sources)].sort();
    expect(scanned).toEqual([...listedImages(security)].sort());
    expect(scanned).toHaveLength(5);
  });
  it("an image added to a script but not to the list goes red", () => {
    expect(pinnedImageFaults(security, [...sources, `docker run example/tool:1.0@sha256:${"a".repeat(64)}`])).toEqual(["example/tool is pinned by hand but not listed in SECURITY.md"]);
  });
  it.each([
    ["an official image without a namespace", "alpine@sha256:", "alpine"],
    ["an official image with a tag and no namespace", "node:22@sha256:", "node"],
    ["an image from another registry", "image: ghcr.io/example/tool:2@sha256:", "ghcr.io/example/tool"],
    ["the default of a shell parameter", 'X="${Y:-example/tool:1@sha256:', "example/tool"],
  ])("%s, pinned and unlisted, goes red", (_n, ref, name) => {
    expect(pinnedImageFaults(security, [...sources, `FROM ${ref}${"b".repeat(64)}`])).toEqual([`${name} is pinned by hand but not listed in SECURITY.md`]);
  });
  it("does not read a digest without an image name, or a uses: line, as an image", () => {
    const d = `@sha256:${"c".repeat(64)}`;
    expect(pinnedImageFaults(security, [...sources, `IMAGE="$name${d}"`, `oci://$IMAGE${d}`, `      - uses: actions/checkout${d}`])).toEqual([]);
  });
});

describe("the reader of an if:", () => {
  it("evalIf reads an if: as Actions does: case, mixed types, null, and ! tighter than ==", () => {
    const cases: [string, Record<string, IfValue>, boolean][] = [
      ["vars.X == 'true'", { "vars.X": "TRUE" }, true],
      ["vars.X != 'true'", { "vars.X": "" }, true],
      ["inputs.ref == ''", { "inputs.ref": null }, true],
      ["inputs.ref != ''", { "inputs.ref": null }, false],
      ["inputs.ref == null", { "inputs.ref": null }, true],
      ["inputs.b != true", { "inputs.b": null }, true],
      ["inputs.b == true", { "inputs.b": true }, true],
      ["vars.X == 1", { "vars.X": "1" }, true],
      ["vars.X == 0", { "vars.X": "abc" }, false],
      // ! binds tighter than ==: !'a' is false, and false == false
      ["!vars.X == false", { "vars.X": "a" }, true],
      ["!(vars.X == 'b')", { "vars.X": "a" }, true],
      ["!vars.X == 'b'", { "vars.X": "a" }, false],
      ["vars.X == 'a' || vars.X == 'b' && false", { "vars.X": "a" }, true],
      ["!cancelled() && needs.a.result == 'success'", { "needs.a.result": "success" }, true],
    ];
    for (const [expr, ctx, want] of cases) expect(evalIf(expr, ctx), expr).toBe(want);
    for (const bad of ["unknown.name == 'x'", "(vars.X == 'a'", "vars.X === 'a'"]) expect(() => evalIf(bad, { "vars.X": "a" }), bad).toThrow();
  });
});

/**
 * Every test pipeline within 15 minutes: the jobs of a
 * workflow with no `timeout-minutes` of their own or one over 15, by id. A job
 * that calls a reusable workflow (`uses:` at job level) cannot carry one; the
 * called workflow's jobs are held to it instead.
 */
export function timeoutFaults(text: string, max = 15): string[] {
  const faults: string[] = [];
  for (const id of jobNamesById(text)) {
    const body = job(text, id);
    if (/\n {4}uses: /.test(body)) continue;
    const m = /\n {4}timeout-minutes: (.+)\n/.exec(body);
    if (m === null) faults.push(`${id}: no timeout-minutes`);
    else if (!/^\d+$/.test(m[1] ?? "") || Number(m[1]) > max || Number(m[1]) < 1) faults.push(`${id}: timeout-minutes ${m[1] ?? ""}, not 1 to ${String(max)}`);
  }
  return faults;
}

describe("every job ends within 15 minutes", () => {
  it("every job of every workflow carries timeout-minutes of at most 15", () => {
    for (const n of workflows) expect(timeoutFaults(readFileSync(join(WF, n), "utf8")), n).toEqual([]);
    // the gate reads every job: release.yml has five
    expect(jobNamesById(release)).toHaveLength(5);
  });

  it("names a job with no timeout, one over 15 and one that is not a number, and passes a reusable call", () => {
    const drop = release.replace(/(\n {2}publish:\n[^]*?)\n {4}timeout-minutes: 15\n/, "$1\n");
    expect(timeoutFaults(drop)).toEqual(["publish: no timeout-minutes"]);
    const long = mutation.replace(/(\n {2}shards:\n[^]*?\n {4}timeout-minutes: )15\n/, "$116\n");
    expect(timeoutFaults(long)).toEqual(["shards: timeout-minutes 16, not 1 to 15"]);
    const expr = release.replace(/(\n {2}tag:\n[^]*?\n {4}timeout-minutes: )\d+\n/, "$1${{ inputs.t }}\n");
    expect(timeoutFaults(expr)).toEqual(["tag: timeout-minutes ${{ inputs.t }}, not 1 to 15"]);
    expect(job(readFileSync(join(WF, "mutation-nightly.yml"), "utf8"), "mutants")).toContain("\n    uses: ./.github/workflows/mutation.yml\n");
  });
});
