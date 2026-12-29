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
     (CI and Security checked again first; an existing tag is refused)
  -> the release workflow, started on that tag:
     gate, the change's mutants (npm run mutate, in parallel shards), build,
     push by digest, sign,
     attest, verify, tag the image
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
Every mutant of `npm run mutate` that the change since the last published
release can have moved ([which](#the-mutants)) must then be killed on
that commit (Mutation shard jobs in parallel, gathered by the Mutation check
job); a survivor stops the release before anything is built. The whole set runs once a night on `main`,
and no release starts while the issue of a red night is open.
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

After the gate and before anything is built, the
release runs (mutation.yml), on the tagged commit, every mutant of
`npm run mutate` that the change since the last published release can have
moved, in parallel Mutation shard jobs (`--shard k/n`), gathered by the Mutation
check job that the build waits for. scripts/mutant-scope.ts lists them: the
mutant is new or was edited; its file changed; one of its tests changed, or
something such a test imports or reads; or, for a mutant of a migration, a
changed SQL file touches what the mutant's own statement touches, under any name
it had. Those whose own file changed, and the new and edited ones, are always
judged; the others as far as one wave of fourteen shards holds them, about eight
minutes. What the wave does not hold is left to the nightly run,
and so is every mutant after a change of the mutation runner (its scripts, or
vitest, tsx, pg or typescript in package-lock.json) or a migration that changes
something under a name built at run time. The head of that script lists
what it does not see.

Every mutant is judged once a night on `main`
(mutation-nightly.yml, at most eight shards at a time), unless that commit passed
already; by hand with `gh workflow run mutation-nightly.yml --ref main`. A
survivor there is a weak test: the night opens the issue "The nightly mutation run
is red", or comments it while it is open (scripts/mutation-night.sh), and the test
is repaired on `main`. No release starts that run or waits for it, but the release
gate refuses, with its number, while that issue is open: close it with the repair
and re-run the failed job; no second full run is needed. It refuses too when the
newest completed run on `main` is older than 48 hours or there is none, and when it
did not succeed and its report job did not either: start one by hand then, as before
the first night.

The shards are cut by cost
(scripts/mutate-run.ts planShards): scripts/mutant-costs.tsv holds the seconds
each mutant took, counted on the middle runner (scripts/next-costs.ts: one runner
is up to twice as fast as another), a mutant missing from it costs the median of
its run or suite, and
the mutants are dealt dearest first to the shard that ends cheapest, a shard
paying a few seconds of its control run for each test file. test/mutants.test.ts proves the
shards are disjoint and together the whole set, and that by the committed file
a shard ends in 8 minutes on the slowest runner, of the 15 every job has; only a
mutant that is dearer than a whole shard has one of its own and may take longer. At most fourteen
run at a time. Each shard uploads the seconds it measured; the Mutation check
writes them into that commit's cost file and uploads it as the artifact
`mutant-costs`. **After each release, commit that artifact as
scripts/mutant-costs.tsv.**

A survivor in any shard, a shard that does not finish, a mutant whose pattern no longer matches
or matches more than one place (test/mutants.test.ts refuses both first), or a unit or database run that fails before any mutant is planted (each
test file is run once, unmutated, first) stops the release. That run is
the tally: there is no separate local run of the full set before a release,
and no pull request or push runs it. A pull request that adds or changes a
mutant proves it with `npm run mutate -- --only <text>`. A release stopped by
a survivor is the last case of the next section: the fault is in the tagged commit.

## When a release stops

A version tag is never reused, moved or deleted, so
which recovery applies depends on how far the release got:

- **Nothing published yet** (no `:X.Y.Z` image tag; the gate, the mutation
  check (a timeout, not a survivor), the build, the push or the verification
  failed for a reason outside the tagged commit, such as a registry or runner
  outage): start the release again on its tag,
  `gh workflow run release.yml --ref vX.Y.Z`. The gate runs again in full. A
  run on the same tag repeats the same time limit and the same shards,
  so a mutation shard that times out again on that commit needs a new patch
  release with a smaller `BUDGET_S` in scripts/mutant-scope.ts (never a `timeout-minutes` over 15, which
  test/workflows.test.ts refuses); a tag is never reused.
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
  (reading the tag back, or the dispatch): a re-run of the tag job is refused,
  because the tag exists. Start the release on the tag,
  `gh workflow run release.yml --ref vX.Y.Z`. The next push to main builds the
  release pull request, or start it now with
  `gh workflow run release-please.yml --ref main`.
- **The fault is in the tagged commit itself** (the version, the schema head
  or a check of the image is wrong): none of the above; fix it on `main` and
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
