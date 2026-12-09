---
"@osdlc/typed-gh": minor
---

Every call now works with gh 2.4.0 and later, and gives the same result on
every release: a test runs gh 2.4.0, 2.23.0, 2.45.0, 2.46.0 and 2.106.1 against
a fake GitHub API (`pnpm --filter @osdlc/typed-gh run test:gh-releases`), and CI
runs it. Where an old gh lacks a command, flag or `--json` field, the call goes
through `gh api` instead of probing gh's version. `prList`, `prView`,
`openPrsForBranch`, `createPr`, `prMerge`, `prSetDraft`, `prUpdateBranch`,
`repoView`, `repoList`, `labelList`, `createLabel`, `editLabel` and `searchPrs`
do so. The README's "Which gh releases" section has the details.

**Breaking:**

- Those thirteen verb functions return a `GhSteps`, not a `GhVerb`: a
  generator of runs with no `argv`. Run one with `runVerb`, `runVerbAsync` or a
  client. `isSteps(call)` tells the two apart, and `GhCall` is either. The list
  verbs' value types lose `| null`.
- A client that names no `repo` asks gh which repository the clone is
  (`gh repo view --json nameWithOwner,url`) before each of those calls: one
  more `gh` run. The host comes from the clone's URL.
- A call through `gh api` sends the target's host in `GH_HOST`, not
  `--hostname`, which refuses a host with a port in every gh release. That
  covers `api`, `graphql`, `prActivity`, `prReviewThreads`, `createReview` and
  `issueCommentEdit` too: their `argv` no longer holds `--hostname`, and their
  `env` holds `GH_HOST`. A runner that drops `env` sends them to gh's default
  host.
- `prList`, `prView` and `openPrsForBranch` throw `RangeError` for a field
  `PullRequest` does not read, and `searchPrs` for one `PrSearchHit` does not;
  gh used to refuse it when the call ran.
- `prMerge` follows current gh on every release: a PR already merged, or
  already in the merge queue, is left alone; a PR whose base needs a merge
  queue is added to it; a PR the base protects, that is behind or that
  conflicts is refused with gh's message. `prSetDraft` and `prUpdateBranch` do
  nothing for a PR already in that state.
- `editLabel` with neither a color nor a description throws `RangeError`.
  `createLabel` and `editLabel` take a color with or without `#`.
- `searchPrs` and `prList({ headPrefix })` group your query in parentheses, so
  an `OR` in it does not reach past the qualifiers they add.
- A bot author read from GraphQL is a bot by its `__typename`, so `isBot` is
  right on every release.

New: `baseRefOid` is in `prView`'s and `prList`'s default fields, on every gh.
`PR_FIELDS` lists the fields `PullRequest` reads. `@osdlc/typed-gh/testing`
adds `fakeGitHub` (experimental), a fake GitHub API whose runners answer the
library's `gh api` calls, so a test of a tool built on the library need not
write GraphQL answers. A test fake that answered `gh pr list`, `gh pr view`,
`gh repo view`, `gh label` or `gh search prs` for these calls must answer
their `gh api` calls instead, or use `fakeGitHub`.

Fixed: `prList` with `head` or `headPrefix` through search filters the rows on
the head branch as it reads them, and reads on until `limit` rows pass, so
newer PRs from other branches that search's `head:` also matched no longer hide
a matching one. `runVerbAsync` starts no `gh` run once its signal has aborted:
a call aborted before it runs, or between two of its runs, rejects with an
`aborted` failure, and a probe such as `api` answers with it.
