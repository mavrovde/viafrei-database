#!/usr/bin/env bash
# full-run-green.sh vX.Y.Z: may this release go on, as far as the full mutation run after the last X.Y.0 says?
#
# A X.Y.0 release starts mutation.yml on its tag for every mutant once its image is out. This asks for the newest full
# run (a dispatch of mutation.yml) on a commit from the last PUBLISHED X.Y.0 below this tag up to this tag: it must have
# concluded success. A red, cancelled or unfinished run is a refusal, so a survivor waits for nobody to read it; the way
# on is to repair the test on main and run `gh workflow run mutation.yml --ref main` until it is green.
# No full run at all passes only when that release judged every mutant itself: its tree has no mutation.yml (up to
# 0.39.0), or its release run skipped "Start the full mutation run" behind a green Mutation check.
#
# Runs in a checkout with the tags and main's history. Needs GH_REPO and GH_TOKEN; GH_BIN names another gh (the self-test).
# Exit 0 go on, 1 refused, 2 a wrong call.
set -euo pipefail

TAG=${1:-}
FINAL='^v[0-9]+\.[0-9]+\.[0-9]+$'
[[ $TAG =~ $FINAL && ${GH_REPO:-} =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "usage: GH_REPO=owner/repo $0 <vX.Y.Z>" >&2; exit 2; }
GH=${GH_BIN:-gh}
refuse() { echo "::error::$1"; exit 1; }

published=$("$GH" api --paginate "repos/$GH_REPO/releases?per_page=100" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name') || refuse "the published releases could not be read"
last=""
while read -r t; do
  [[ $t != "$TAG" ]] || break
  if [[ $t =~ $FINAL && $t == *.0 ]]; then last=$t; fi
done < <({ grep -E "$FINAL" <<<"$published" || true; echo "$TAG"; } | sort -uV)
[[ -n $last ]] || { echo "no published X.Y.0 before $TAG: no full mutation run to ask for"; exit 0; }

range=$({ git rev-parse "$last^{commit}"; git rev-list "$last^{commit}..$TAG^{commit}"; }) || refuse "the commits from $last to $TAG could not be read"
runs=$("$GH" api --paginate "repos/$GH_REPO/actions/workflows/mutation.yml/runs?event=workflow_dispatch&per_page=100" --jq '.workflow_runs[] | "\(.created_at) \(.head_sha) \(.status) \(.conclusion)"') || refuse "the runs of mutation.yml could not be read"
newest=$({ grep -F -f <(printf '%s\n' "$range") <<<"$runs" || true; } | sort | tail -n 1)
if [[ -n $newest ]]; then
  [[ $newest == *" completed success" ]] || refuse "the newest full mutation run since $last is '$newest', not a success: repair the test on main, run 'gh workflow run mutation.yml --ref main', and release once it is green"
  echo "the newest full mutation run since $last passed ($newest)"
  exit 0
fi

if ! git cat-file -e "$last^{commit}:.github/workflows/mutation.yml" 2> /dev/null; then
  echo "$last judged every mutant in its own release run"
  exit 0
fi
id=$("$GH" api "repos/$GH_REPO/actions/workflows/release.yml/runs?branch=$last&status=success&per_page=1" --jq '.workflow_runs[0].id') || refuse "the release run of $last could not be read"
jobs=$("$GH" api --paginate "repos/$GH_REPO/actions/runs/$id/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion) \(.name)"') || refuse "the jobs of the release run of $last could not be read"
if grep -qxF 'skipped Start the full mutation run' <<<"$jobs" && grep -qxF 'success Mutants / Mutation check' <<<"$jobs"; then
  echo "$last judged every mutant in its own release run"
  exit 0
fi
refuse "$last has no full mutation run: start it with 'gh workflow run mutation.yml --ref $last'"
