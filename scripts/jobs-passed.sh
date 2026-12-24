#!/usr/bin/env bash
# jobs-passed.sh SHA: did every required job really run and succeed on SHA, a commit of main?
#
# A run concludes success when a job of it was skipped, and scripts/ci-gate.ts reads runs. This reads the jobs of the
# newest push-to-main run of each workflow: each name below must be there with the conclusion success; skipped,
# cancelled, missing or unreadable is a refusal. "Integration tests (PostGIS)" is green only when the coverage shards
# ran green on this commit, or on the pull request of the very same tree (scripts/same-tree.sh).
# Exit 0 passed, 1 refused, 2 a wrong call. Needs GH_REPO and GH_TOKEN; GH_BIN names another gh (the self-test).
set -euo pipefail

SHA=${1:-}
[[ $SHA =~ ^[0-9a-f]{40}$ && ${GH_REPO:-} =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "usage: GH_REPO=owner/repo $0 <40-hex sha>" >&2; exit 2; }
GH=${GH_BIN:-gh}
REQUIRED='ci.yml|Lint
ci.yml|Unit tests
ci.yml|Migration lint
ci.yml|Integration tests (PostGIS)
ci.yml|Image (build, scan, healthz)
security.yml|CodeQL (TypeScript)
security.yml|Secrets in history (gitleaks)'

fails=0
last=""
jobs=""
while IFS='|' read -r wf name; do
  if [[ $wf != "$last" ]]; then
    last=$wf
    id=$("$GH" api "repos/$GH_REPO/actions/workflows/$wf/runs?head_sha=$SHA&event=push&branch=main&per_page=100" --jq '.workflow_runs | sort_by(.created_at) | last | .id' 2> /dev/null) || id=""
    jobs=""
    if [[ $id =~ ^[0-9]+$ ]]; then jobs=$("$GH" api --paginate "repos/$GH_REPO/actions/runs/$id/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion) \(.name)"' 2> /dev/null) || jobs=""; fi
    [[ -n $jobs ]] || echo "::error::no job of $wf on $SHA could be read"
  fi
  got=$(awk -v n="$name" '{ c = $1; sub(/^[^ ]+ /, ""); if ($0 == n) print c }' <<<"$jobs")
  if [[ $got == success ]]; then echo "✓ $wf: $name"; else
    echo "::error::$wf: '$name' is '${got:-missing}', not success"
    fails=$((fails + 1))
  fi
done <<<"$REQUIRED"
(( fails == 0 ))
