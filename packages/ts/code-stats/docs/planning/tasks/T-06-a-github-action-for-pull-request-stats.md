---
id: T-06
type: task
state: open
created: 2026-12-21
---

# T-06: A GitHub Action that posts the stats on each pull request

## Goal

A repository adds one workflow step and gets the `code-stats diff` table on every pull request:
one comment, edited in place on each push, and the same table in the run's job summary. The
action is published on the GitHub Marketplace.

## Today

The table exists: `code-stats diff <pr>` renders it and `--write` puts it in the PR body. Nothing
runs it in CI. The actions in `packages/gh-actions/` are used by path from osdlc/osdlc, and the
Marketplace lists only an `action.yml` at a repository's root.

## Approach

1. A composite action in `packages/gh-actions/code-stats/`, the shape of `pr-update`: an
   `action.yml`, README, CHANGELOG, licences and a dry-run test. It runs
   `npx @osdlc/code-stats@<code-stats-version> diff <base>...<head>` and posts the markdown it
   prints. Done: [`packages/gh-actions/code-stats/`](../../../../../gh-actions/code-stats/).
2. Output: the job summary always. On a pull request from the same repository, one comment
   found by a hidden marker (`<!-- osdlc-code-stats-action -->`) and edited, or created on the first run.
   Never a second comment.
3. Trigger `pull_request` only. A fork's token is read-only, so a fork PR gets the job summary
   and a log line saying why there is no comment. `pull_request_target` is refused: code-stats
   resolves `typescript` and the tree-sitter grammars from the checked-out project first
   (`src/peer.ts`), so a fork could run its own code with the write token.
4. Publish: a publish-only mirror, `osdlc/code-stats-action`, generated on release with
   `action.yml` at its root, tagged `v1.2.3` with a moving `v1`. The `name:` is
   `osdlc code-stats`, unique on the Marketplace (`code-stats` is a GitHub user), with
   `branding:`. The `code-stats-action release` workflow writes it from a `gh-actions/vX.Y.Z`
   tag, so both share one version, and `build-mirror.sh` writes its tree. The listing is set on
   a release in GitHub's UI.

## Later

- Comments on fork PRs with two workflows: `pull_request` computes the report and uploads it as
  an artifact; `workflow_run` holds the write token, never checks out the PR, and edits the
  comment from the artifact.
- A bundled JavaScript action (`runs: using: node24`) if the `npx` install time matters.
- A `fail-on` threshold, such as a complexity jump.
- If a release made by the workflow is not listed on the Marketplace without the UI checkbox,
  that click stays a manual step per release: GitHub documents no API for it.

## Acceptance criteria

- [x] A pull request gets one stats comment, and a second push edits it: #1363, and 39
  pull requests in osdlc/osdlc since.
- [ ] A fork pull request gets the job summary and no failed step.
- [ ] `osdlc/code-stats-action` is generated from a release and listed on the Marketplace.
