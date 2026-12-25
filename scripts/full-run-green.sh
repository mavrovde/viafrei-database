#!/usr/bin/env bash
# full-run-green.sh vX.Y.Z: may this release go on, as far as the full mutation runs of the releases before it say?
#
# A release judges the mutants its change can have moved. A X.Y.0 release, and one that left mutants to it, then starts
# mutation.yml on its tag for every mutant ("Start the full mutation run" of release.yml). This walks back over the
# PUBLISHED releases below the tag. The newest full run (a dispatch of mutation.yml) on a commit from a release up to
# this tag decides: success goes on, a red, cancelled or unfinished one is a refusal. A release with no such run must
# have needed none, which its own release run shows by a skipped start job behind a green "Mutants / Mutation check":
# a X.Y.0 then judged every mutant itself and ends the walk, any other one sends it on to the release before. Else the
# run was needed and never started: a refusal. The walk also ends at a release whose tree has no
# scripts/mutant-scope.ts, which judged every mutant itself (up to 0.39.0 every one did).
# After a refusal: repair the test on main and run `gh workflow run mutation.yml --ref main` until it is green.
#
# Runs in a checkout with the tags and main's history. Needs GH_REPO and GH_TOKEN; GH_BIN names another gh (the
# self-test). Exit 0 go on, 1 refused, 2 a wrong call.
set -euo pipefail

TAG=${1:-}
FINAL='^v[0-9]+\.[0-9]+\.[0-9]+$'
[[ $TAG =~ $FINAL && ${GH_REPO:-} =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "usage: GH_REPO=owner/repo $0 <vX.Y.Z>" >&2; exit 2; }
GH=${GH_BIN:-gh}
refuse() { echo "::error::$1"; exit 1; }

published=$("$GH" api --paginate "repos/$GH_REPO/releases?per_page=100" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name') || refuse "the published releases could not be read"
runs=$("$GH" api --paginate "repos/$GH_REPO/actions/workflows/mutation.yml/runs?event=workflow_dispatch&per_page=100" --jq '.workflow_runs[] | "\(.created_at) \(.head_sha) \(.status) \(.conclusion)"') || refuse "the runs of mutation.yml could not be read"

# Whether the release $1 left nothing to a full run: its successful release run skipped the start job behind green mutants.
needed_none() {
  local id jobs
  id=$("$GH" api "repos/$GH_REPO/actions/workflows/release.yml/runs?branch=$1&status=success&per_page=1" --jq '.workflow_runs[0].id // empty') || refuse "the release run of $1 could not be read"
  [[ -n $id ]] || return 1
  jobs=$("$GH" api --paginate "repos/$GH_REPO/actions/runs/$id/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion) \(.name)"') || refuse "the jobs of the release run of $1 could not be read"
  grep -qxF 'skipped Start the full mutation run' <<<"$jobs" && grep -qxF 'success Mutants / Mutation check' <<<"$jobs"
}

below=$({ grep -E "$FINAL" <<<"$published" || true; echo "$TAG"; } | sort -uV | awk -v tag="$TAG" '$0 == tag { exit } { print }' | sort -rV)
while read -r r; do
  [[ -n $r ]] || continue
  range=$({ git rev-parse "$r^{commit}"; git rev-list "$r^{commit}..$TAG^{commit}"; }) || refuse "the commits from $r to $TAG could not be read"
  newest=$({ grep -F -f <(printf '%s\n' "$range") <<<"$runs" || true; } | sort | tail -n 1)
  if [[ -n $newest ]]; then
    [[ $newest == *" completed success" ]] || refuse "the newest full mutation run since $r is '$newest', not a success: repair the test on main, run 'gh workflow run mutation.yml --ref main', and release once it is green"
    echo "the newest full mutation run since $r passed ($newest)"
    exit 0
  fi
  if ! git cat-file -e "$r^{commit}:scripts/mutant-scope.ts" 2> /dev/null; then
    echo "$r judged every mutant in its own release run"
    exit 0
  fi
  needed_none "$r" || refuse "$r needs a full mutation run and has none: start it with 'gh workflow run mutation.yml --ref $r'"
  if [[ $r == *.0 ]]; then
    echo "$r judged every mutant in its own release run"
    exit 0
  fi
  echo "$r left nothing to a full mutation run"
done <<<"$below"
echo "no published release before $TAG asks for a full mutation run"
