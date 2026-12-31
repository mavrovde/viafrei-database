# Releasing

A merged release pull request releases by itself. This page says what is published, how to verify it, and what to do
when a release stops on the way.

## Images and versions

Images are published to `ghcr.io/mavrovde/viafrei-database` for releases
only, never for a branch or a commit on `main`. The version is the semantic
version of this database service (`package.json`): a minor adds migrations or
a capability, a patch fixes one, and a migration that changes what an existing
reader sees is said in the release notes.

| Tag | Points at |
|---|---|
| `X.Y.Z` | that release; never moved or re-pushed |
| `X.Y` | the newest patch of that minor |
| `latest` | the newest release |

`X.Y` and `latest` follow the highest `vX.Y.Z` **tag**, counted when a
release runs. A tag whose release failed still counts: a later, lower patch
does not move `latest` past it. A version tag is never reused, moved or
deleted: a release that stopped for an outside reason is started again on
the same tag, and a fault in the tagged commit is fixed forward with a new
patch or minor ([below](#when-a-release-stops) says which applies when).

0.29.0 is such a tag: its release stopped in the mutation check, so there is no
0.29.0 image. 0.30.0 contains everything of 0.29.0; from 0.28.0, go to 0.30.0.

Versions come from the commit messages on `main`
([Conventional Commits](../CONTRIBUTING.md#pull-requests)). release-please keeps
a release pull request open that bumps `package.json` and writes the
`CHANGELOG.md` section; merging it releases:

```text
merge of the release pull request into main
  -> CI and Security succeed on that commit
  -> a draft GitHub release, then the annotated tag vX.Y.Z on that commit
     (CI and Security checked again first, and that no night has an open fault; an
     existing tag is refused)
  -> the release workflow, started on that tag:
     gate, build, push by digest, sign, attest, verify, tag the image
  -> the draft release is published with the image digest and how to verify it
```

The next release pull request is built only once the released version has its
tag: the tag job starts release-please again for that, after it has started
the release. Until the tag exists, release-please would count from
bootstrap-sha (the 0.1.0 commit) and list released changes again.

The release workflow always runs on a tag, so whatever started it (the
release pull request, a maintainer pushing an annotated `vX.Y.Z` tag by hand,
or a retry with `gh workflow run release.yml --ref vX.Y.Z`) it passes the same
gate and signs with the same identity.

A release is published only from an annotated `vX.Y.Z` tag (no pre-release
suffix: an `rc` tag publishes nothing) whose version equals `package.json`,
whose commit is on `main` and whose CI and Security workflows concluded
successfully on that commit (the newest run of each, a push to `main`), every
required job of them run and green: a skipped job is no evidence.
No night may have an open fault either: every mutant is judged
[once a night](#the-mutants) on `main`, and by no release.
Each image is built for `linux/amd64` only (0.39.0 is the last with
`linux/arm64`; on an ARM machine pull and run it with
`--platform linux/amd64`), carries the OCI
`version`, `revision` and `source` labels, and is signed with cosign (keyless)
with a build-provenance attestation and an SPDX SBOM. Before it is pushed, the
release checks that `docker run IMAGE version` reports the tag's version and
that the image's schema head is the newest version in the tree. It is pushed
by digest only, signed and attested, then pulled, verified and probed
(`/healthz`, `/ready`). Only then are the tags above pointed at that digest,
so a release that fails on the way leaves no tag behind. The release page
is published last and carries the digest and the commands below.

Pin by digest, and verify the signature before you run it:

```bash
cosign verify ghcr.io/mavrovde/viafrei-database@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/mavrovde/viafrei-database/\.github/workflows/release\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$'
gh attestation verify oci://ghcr.io/mavrovde/viafrei-database@sha256:<digest> --repo mavrovde/viafrei-database \
  --signer-workflow mavrovde/viafrei-database/.github/workflows/release.yml
```

The identity accepts the release workflow on a version tag only, so an image
signed from a branch or by any other workflow does not verify. A tag runs the
workflow file of the commit it points at, so also check that the commit which
signed the image is on `main`:

```bash
sha=$(cosign verify ghcr.io/mavrovde/viafrei-database@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/mavrovde/viafrei-database/\.github/workflows/release\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$' \
  --output json | jq -r '.[0].optional.githubWorkflowSha')
gh api "repos/mavrovde/viafrei-database/compare/main...$sha" --jq .status   # must print identical or behind
```

Anything else (`ahead`, `diverged`, an error) means the image was not built
from `main`'s history: do not run it.

## The mutants

Every mutant of `npm run mutate` is judged once a night on `main`, and nowhere
else: no pull request, no release, no tag and no push runs one.

| Workflow | Starts (Berlin) | Runs | Machines | About |
|---|---|---|---|---|
| `mutation-nightly.yml` | 00:37 | every mutant (part `mutants`) | 16 | 70 min, by two hours on 8 machines in December 2026; not yet run so |

GitHub may start a scheduled run up to 45 minutes late. The account's 20 jobs are
shared by several repositories, whose nights follow one another: this one,
viafrei-mcp 02:47, viafrei-web 04:07, viafrei-api 05:17.

`scripts/night.sh` decides (`scripts/night.test.sh`):

- A night is left out, and counts as green, when the newest run passed and judged
  every mutant on this very commit.
- What was cut by its time limit, or lost its machine, is repeated once by itself:
  the mutants that were not killed yet.
- A red night opens one issue, "The night is red: Mutation nightly", or comments it
  while it is open. The next green run closes it.
- **A release goes out when it is ready; the night is its insurance.** It waits for
  no night. Only a fault a night found stops it, because a known fault is not ready:
  repair it on `main`, repeat the night there, and release then:
  `gh workflow run mutation-nightly.yml --ref main -f repeat=<run id>`. That holds
  until a later run is green, however old the finding is and whatever was cut or
  cancelled since.
- **Everything else is a notice** in the summary of the release's job, and the
  release goes on: a night that never ran, is still running, was cut, was cancelled
  or lost its machine, a last green night older than 48 hours, an answer GitHub does
  not give.
- The repeat judges what was not killed in that run and what the change since can
  have moved, and holds both, with the names that were killed before, to the whole
  list. `scripts/mutant-scope.ts` says what a change can move, when it judges every
  mutant instead, and what it does not see; the next night judges every mutant.
- A finding is not repeated away: on its own commit the repeat is refused. (A whole
  night by hand, `gh workflow run mutation-nightly.yml --ref main`, and GitHub's own
  "Re-run" judge anew and are not refused.)

A green night speaks for the commit it ran on. A release may hold changes merged
since, which no night has seen yet; the next one judges them, and what it finds
then stops the release after. So a pull request that adds or changes a mutant, or what
one is planted in, proves it with `npm run mutate -- --only <text>`.

The shards are cut by cost
(scripts/mutate-run.ts planShards): scripts/mutant-costs.tsv holds the seconds
each mutant took, counted on the middle runner (scripts/next-costs.ts: one runner
is up to twice as fast as another), a mutant missing from it costs the median of
its run or suite, and
the mutants are dealt dearest first to the shard that ends cheapest, a shard
paying a few seconds of its control run for each test file. test/mutants.test.ts proves the
shards are disjoint and together the whole set, and that by the committed file
a shard ends in 8 minutes on the slowest runner, of the 15 every job has; only a
mutant that is dearer than a whole shard has one of its own and may take longer. At most sixteen
run at a time. A shard that is cut twice needs a smaller `BUDGET_S` in
scripts/mutant-scope.ts, never a `timeout-minutes` over 15, which
test/workflows.test.ts refuses. Each shard uploads the seconds it measured; the
Mutation check writes them into that commit's cost file and uploads it as the
artifact `mutant-costs`. **Before each release, commit that artifact of the last
whole night as scripts/mutant-costs.tsv.**

A survivor in any shard, a shard that does not finish, a mutant whose pattern no longer matches
or matches more than one place (test/mutants.test.ts refuses both first), or a unit or database run that fails before any mutant is planted (each
test file is run once, unmutated, first) makes the night red.

## When a release stops

A version tag is never reused, moved or deleted, so
which recovery applies depends on how far the release got:

- **A night found a fault** (the tag job refuses and names the run, before the tag
  exists; a night that was only cut stops nothing). What was at fault decides:
  - *Only a test.* Repair the test on `main`, repeat the night
    there ([The mutants](#the-mutants)), and once that is green re-run the
    failed job, `gh run rerun <run-id> --failed`, as long as only the test was
    repaired since: then the database of the release commit is the one the night
    passed.
  - *A migration or the program.* Do not re-run the job: it would tag the old
    commit, with the fault in it, behind a green gate. A pull request repairs the
    fault and reverts the release commit (every file it changed: the versions,
    `CHANGELOG.md`, the manifest), and the draft release is deleted by hand:
    without the tag of the manifest's version, release-please counts from
    bootstrap-sha and proposes a wrong version. After the merge repeat the night.
    The next release pull request is the same version again, with the repair in it.
- **Nothing published yet** (no `:X.Y.Z` image tag; the gate, the build, the
  push or the verification failed for a reason outside the tagged commit, such
  as a registry or runner outage, or a finding of a night after the tag that was
  a test's fault alone and is repaired and green): start the release
  again on its tag, `gh workflow run release.yml --ref vX.Y.Z`. The gate runs
  again in full.
- **The image is tagged but the release page is not published** (the
  `release-page` job failed): re-run only the failed job of that run,
  `gh run rerun <run-id> --failed`. A new run would be refused, because
  `:X.Y.Z` exists and a release is never re-tagged.
- **The release-please run could not find the release run** (its tag job
  failed waiting, or the release run was cancelled while it was pending): if
  no release run on the tag ran to the end, start it on the tag as in the
  first case.
- **The tag job failed before the tag existed** (a check of the release
  commit, or creating the tag): no release pull request is built until the
  tag exists, because release-please would otherwise count from bootstrap-sha
  (the 0.1.0 commit) and list released changes again. Fix the cause and re-run
  the failed job, `gh run rerun <run-id> --failed`; it creates the tag, starts
  the release on it and builds the next release pull request.
- **The tag job failed after the tag existed, before release.yml started**
  (reading the tag back, which is tried five times, or the dispatch): a re-run
  of the tag job is refused, because the tag exists. Start the release on the tag,
  `gh workflow run release.yml --ref vX.Y.Z`. The next push to main builds the
  release pull request, or start it now with
  `gh workflow run release-please.yml --ref main`.
- **GitHub started no run of CI or Security for the release pull request:** the
  approval job waits 180 s, then closes and opens the pull request once
  (`scripts/reopen-release-pr.sh`), which is the event the runs start on, and
  waits again. Red after that: re-run the failed job once the runs are listed.
- **The fault is in the tagged commit itself** (the version, the schema head
  or a check of the image is wrong, or a night found it after the tag): none of the above; fix it on `main` and
  release a new patch. The failed tag still counts for `:latest` and `:X.Y`.

## Settings of the repository

The repository allows GitHub Actions to create pull requests
(Settings, Actions, General, Workflow permissions: "Allow GitHub Actions to
create and approve pull requests"), because release-please opens the release
pull request with the workflow's built-in token; this is low risk here because
`main` requires 0 approving reviews, so an approval by the token unlocks
nothing, and `release-please.yml` is the only workflow granted
`pull-requests: write`. Releases are serialised in one concurrency group: a
running release is never cancelled, but a release still pending behind it is
replaced by a newer pending one, so start one release at a time.
