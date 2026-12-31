#!/usr/bin/env bash
# reopen-release-pr.sh BRANCH: close the open release pull request of BRANCH and open it again.
#
# GitHub sometimes starts no run for a change of a pull request (viafrei-web: on 17 December 2026 Security ran and CI
# did not, on 22 December neither). Such a run never comes, however long approve-release-runs.sh waits, and the pull
# request stays without its required checks until somebody opens it anew. Opening it again is the event GitHub starts
# the runs for. The commit, the branch and the text stay as they are.
#
# Needs GH_TOKEN (pull-requests: write) and GH_REPO. REOPEN_PAUSE_S is the pause between tries to open it (3 s).
# Exit 0 it is open again; 1 it is not (the message says what to do); 2 a wrong call, or not exactly one such pull request.
set -euo pipefail

branch=${1:-}
[[ $branch =~ ^release-please--[A-Za-z0-9._-]+$ ]] || { echo "FAIL: '$branch' is not a release-please branch" >&2; exit 2; }
: "${GH_REPO:?GH_REPO must name the repository}"
pr=$(gh api "repos/$GH_REPO/pulls?state=open&head=${GH_REPO%%/*}:$branch&per_page=100" --jq '.[].number')
[[ $pr =~ ^[0-9]+$ ]] || { echo "FAIL: not exactly one open pull request of $branch: '${pr//$'\n'/ }'" >&2; exit 2; }
# an error may come after GitHub closed it: whatever the answer, the opening follows
gh api -X PATCH "repos/$GH_REPO/pulls/$pr" -f state=closed > /dev/null || echo "closing pull request $pr was answered with an error" >&2
for try in 1 2 3 4 5; do
  # a closed release pull request would be forgotten: it is opened, or the run is red and says so
  if [[ $(gh api -X PATCH "repos/$GH_REPO/pulls/$pr" -f state=open --jq .state) == open ]]; then
    echo "pull request $pr is open again (try $try): GitHub starts its runs"
    exit 0
  fi
  sleep "${REOPEN_PAUSE_S:-3}"
done
echo "::error::pull request $pr of $branch is closed and could not be opened again: open it by hand"
exit 1
