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

`code-stats diff <pr> --comment` keeps the table in one PR comment. A composite action in
`packages/gh-actions/code-stats/` runs code-stats with `npx` and does the comment in shell; the
`code-stats` workflow of osdlc/osdlc runs it. The Marketplace lists only an `action.yml` at a
repository's root, so nothing is published.

## Approach

The work is in the npm package; the action is a thin wrapper in a repository of its own.

```text
osdlc/osdlc                          npm                    osdlc/code-stats-action
packages/ts/code-stats/              @osdlc/code-stats      action.yml  name: osdlc code-stats
  diff --comment, writePrComment ──► (changesets) ───────►  run.sh      Actions glue only
  table, markers, typed-gh                                  package.json + lockfile: the pin
.github/workflows/code-stats.yml ◄── uses: osdlc/code-stats-action@v1
```

1. In the package: `diff --comment` and `writePrComment` find the comment by its first line,
   `<!-- code-stats:comment -->`, edit it or post one, and cut a table too long for a comment.
   Done.
2. In `osdlc/code-stats-action`, public, with `action.yml` at its root: `run.sh` installs the
   pinned `@osdlc/code-stats` with `npm ci`, runs `diff <pr> --comment`, writes the job summary
   and the outputs, and skips the comment on a fork PR, whose token cannot write. A comment that
   cannot be written is a warning: the table still reaches the job summary. The pin is a
   `package.json` dependency with a lockfile, so osdlc's Renovate bumps it (it reads no version
   in `action.yml`), and the lockfile pins code-stats' own dependencies too.
3. Trigger `pull_request` only. `pull_request_target` is refused: code-stats resolves `typescript`
   and the tree-sitter grammars from the checked-out project first (`src/peer.ts`), so a fork
   could run its own code with the write token.
4. Release from that repository: a dispatched workflow tags `v1.2.3`, moves `v1` and makes the
   release, with the CHANGELOG entry as notes. The `name:` is `osdlc code-stats`, unique on the
   Marketplace (`code-stats` is a GitHub user), with `branding:`. The listing is set on a release
   in GitHub's UI.
5. In osdlc/osdlc: the `code-stats` workflow calls `osdlc/code-stats-action@v1`, and
   `packages/gh-actions/code-stats/` is removed.

A mirror written from `packages/gh-actions/` on release was the first plan. It was dropped: the
action uses no monorepo code, only the npm package, so a mirror added a second release step, a
version shared with the other actions, and issues filed where the code is not.

## Later

- Comments on fork PRs with two workflows: `pull_request` computes the report and uploads it as
  an artifact; `workflow_run` holds the write token, never checks out the PR, and edits the
  comment from the artifact.
- A `fail-on` threshold, such as a complexity jump.
- If a release is not listed on the Marketplace without the UI checkbox, that click stays a
  manual step per release: GitHub documents no API for it.

## Acceptance criteria

- [x] A pull request gets one stats comment, and a second push edits it: #1363, and 39 pull
      requests in osdlc/osdlc since, with the first action.
- [ ] The same from `osdlc/code-stats-action`, on that repository's own pull requests.
- [ ] A fork pull request gets the job summary and no failed step.
- [ ] `osdlc/code-stats-action` has a release listed on the Marketplace.
