#!/usr/bin/env bash
# same-tree.sh SHA WORKFLOW: did WORKFLOW (a file name) already pass on the tree of SHA, a commit of main?
#
# Writes same=true to $GITHUB_OUTPUT when all of it holds, and same=false otherwise:
#   - exactly one pull request of this repository was merged as SHA, from a branch of this repository;
#   - the tree of its head is the tree of SHA (the squash merge of an up-to-date branch), so the merge the pull request's
#     run tested had these bytes too;
#   - the newest pull_request run of WORKFLOW on that head concluded success, and so did every job of it: a skipped or
#     cancelled job is no evidence. The one skip allowed is "Tree tested already", which runs on a push alone.
# An answer that cannot be read is same=false: the checks then run. Always exits 0, but 2 on a wrong call.
# Needs GH_REPO and GH_TOKEN; GH_BIN names another gh (the self-test).
set -euo pipefail

SHA=${1:-}
WORKFLOW=${2:-}
[[ $SHA =~ ^[0-9a-f]{40}$ && $WORKFLOW =~ ^[a-z-]+\.yml$ && ${GH_REPO:-} =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "usage: GH_REPO=owner/repo $0 <40-hex sha> <workflow.yml>" >&2; exit 2; }
GH=${GH_BIN:-gh}

say() { # same reason
  echo "same=$1" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "$2" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
}
api() { "$GH" api --paginate "repos/$GH_REPO/$1" --jq "$2" 2> /dev/null; }

head=$(api "commits/$SHA/pulls" ".[] | select(.merged_at != null and .merge_commit_sha == \"$SHA\" and .head.repo.full_name == \"$GH_REPO\") | .head.sha") || say false "the pull request of $SHA could not be read: the checks run"
[[ $head =~ ^[0-9a-f]{40}$ ]] || say false "$SHA is not the merge of one pull request of this repository: the checks run"
want=$(api "git/commits/$SHA" .tree.sha) || say false "the tree of $SHA could not be read: the checks run"
got=$(api "git/commits/$head" .tree.sha) || say false "the tree of $head could not be read: the checks run"
[[ $want =~ ^[0-9a-f]{40}$ && $got == "$want" ]] || say false "the pull request's head $head has another tree than $SHA: the checks run"
run=$("$GH" api "repos/$GH_REPO/actions/workflows/$WORKFLOW/runs?head_sha=$head&event=pull_request&per_page=100" --jq '.workflow_runs | sort_by(.created_at) | last | "\(.id) \(.status) \(.conclusion)"' 2> /dev/null) || say false "the runs of $WORKFLOW on $head could not be read: the checks run"
[[ $run =~ ^[0-9]+\ completed\ success$ ]] || say false "$WORKFLOW on $head is '$run', not a success: the checks run"
id=${run%% *}
jobs=$(api "actions/runs/$id/jobs?per_page=100" '.jobs[] | "\(.conclusion) \(.name)"') || say false "the jobs of run $id could not be read: the checks run"
[[ -n $jobs ]] || say false "run $id lists no job: the checks run"
open=$(grep -v '^success ' <<<"$jobs" | grep -vxF 'skipped Tree tested already' || true)
[[ -z $open ]] || say false "run $id has a job that did not succeed ($(head -n 1 <<<"$open")): the checks run"
say true "$WORKFLOW run $id passed, every job of it, on the same tree ($want, pull request head $head): the coverage run is not repeated"
