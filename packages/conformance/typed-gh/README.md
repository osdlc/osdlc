# typed-gh

Typed calls over the GitHub CLI, `gh`. The family builds each call's command
line and the variables it sets, reads what gh prints (paged output included),
classifies a failed run, and reads GitHub's pull request into one model.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/typed-gh` (reference) | TypeScript | `packages/ts/typed-gh` |
| `typed-gh` | Rust | `packages/rust/typed-gh` |

The Rust crate covers part of the TypeScript package. The suite holds what
both do. The rest is listed below, so that no part of it passes for shared.

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/typed-gh conformance:write
```

to write its `expect` or `error`. Never write those by hand. No case starts a
process: a fake runner answers each call from the case's input.

## What the suite holds

| Section | TypeScript | Rust |
|---|---|---|
| `parse_json_pages` | `parseJsonPages` | `parse_json_pages` |
| `classify_failure` | `classifyGhFailure` | `GhError::kind`, `GhError::is_too_old` |
| `api_command` | `api`, with and without `paginate` | `verbs::api`, `verbs::api_paginate` |
| `graphql_command` | `graphql`, with and without `paginate` | `verbs::graphql`, `verbs::graphql_paginate` |
| `api_answer` | what `api` reads from gh's stdout | what `Gh::api` and `Gh::api_paginate` read |
| `graphql_answer` | what `graphql` reads | what `Gh::graphql` and `Gh::graphql_paginate` read |
| `pull_request` | `prView` with `fields` | `pr_view_with` with `PrField`s |
| `branch_name` | the branch rule of `parsePrRef` | the branch rule of `open_prs_for_branch` |

An `error` is `{ "kind": ... }`. The messages differ by design, so a case never
sets `error.message`. The kinds:

| Kind | TypeScript | Rust |
|---|---|---|
| `refused` | `RangeError` when the call is built | `GhFailureKind::Refused`; a repository `RepoSlug::parse` refuses |
| `unreadable` | a `FailureError` of kind `unreadable`, or a read that is `null` or `malformed` | `GhFailureKind::Unreadable` |

`classify_failure` gives the failure kind as both spell it (`not-authenticated`,
`rate-limited`, …), and `tooOld`: the crate's `is_too_old`, and the package's
"may be too old" message.

## In TypeScript only

None of these has suite cases:

- The pull request calls that go through `gh api` in steps: `prList`, `prFind`,
  `prViewSettled`, `searchPrs`, `createPr`, `prMerge`, `prSetDraft` and
  `prUpdateBranch`. `prView` also reads a PR by branch or URL, and reads its
  comments, reviews and checks. Only the read by number of the fields both
  have is in the suite.
- Repositories and labels: `repoList`, `labelList`, `createLabel`,
  `editLabel`.
- gh's own commands: `issueList`, `issueView`, `editPr`, `prComment`, `prDiff`,
  `setIssueLabel`, `createReview`, `authStatus`, `installed`.
- `prActivity`, `nodesAt`, `graphql` with `partial`, and `api` with `etag` or
  `includeHeaders`.
- `parsePrRef` and `parsePrUrl` beyond the branch rule, the `try` and `soft`
  doors, `AsyncGh`, and `fakeGitHub`.
- The closed enums. The package reads a `mergeable` it does not know as
  `UNKNOWN`, and a `reviewDecision` it does not know as `null`. It upper-cases
  `mergeStateStatus`. The crate passes GitHub's text on.

## In Rust only

- `pr_check_rollup`, `pr_commits`, `pr_reviews` and `issue_comments` (REST,
  100 rows a page), `issue_comment_create`, `commit_status_create`,
  `repo_owner`, `current_login` and `api_write`.
- `Listing::truncated`, `GhError::http_status`, and `Gh::with_deadline`.
- `pr_view` fails on a pull request with more labels than it read.

## In both, without cases

Each builds a different command line or gives a different value in the two, so
the suite does not compare them: `openPrsForBranch` and `open_prs_for_branch`
beyond the branch rule, `repoView` and `repo_view`, `prReviewThreads` and
`pr_review_threads`, `issueCommentEdit` and `issue_comment_edit`, and `raw`.

## In both, but not alike

The suite leaves these out because the two do not agree yet. Each needs a
decision about which one is right, then a fix and a case.
[osdlc/osdlc#1292](https://github.com/osdlc/osdlc/issues/1292) tracks them:

- **A placeholder with no repository.** `api` with `{owner}` or `{repo}` and no
  repository: the package leaves the placeholder for gh to fill from the clone,
  and the crate refuses the call. The same holds for a `fromTarget` variable,
  which the package sends as `-F owner={owner}`.
  [osdlc/osdlc#1274](https://github.com/osdlc/osdlc/pull/1274) changes the package's `api`.
- **A paged GraphQL query.** The crate refuses a paged query without
  `pageInfo`, `hasNextPage` or `endCursor`, and fails when the last page says
  there is a next one. The package checks only for `$endCursor`.
- **The target.** A `hostname` of `''` means no host to the package, and the
  crate refuses it. The package takes `o/.` and `o/..` as repositories, which
  the crate refuses. The crate trims space and drops one `.git`, where the
  package refuses the space and keeps `.git` in the name.
- **Classifying a failure.** The crate takes exit code 4 as `not-authenticated`
  whatever gh printed. The package reads the text only. The package also reads
  stdout, and the crate reads stderr only.
- **Reading answers.** Empty stdout from `api` is a `null` body to the package,
  and unreadable to the crate. Paged REST output whose pages are not arrays is
  a list of pages to the package, and unreadable to the crate. A GraphQL
  `errors` that is neither `null` nor a list fails the crate's read only.
- **The pull request.** A field not asked for is its "not known" value in the
  package (`UNKNOWN`, `null`, `''`) and `None` in the crate. A bot's login is
  `dependabot` in the package and `dependabot[bot]` in the crate: the suite
  compares the crate's `Actor::name`. An empty `headRepositoryOwner` login is
  `''` in the package and `None` in the crate. A null `baseRefOid` is `null`
  in the package, and the crate cannot read it. A pull request that does not
  exist is `null` in the package and a `not-found` error in the crate.
- **The branch rule.** `parsePrRef` trims space around a name, reads digits
  as a number and `owner/name#7` as a reference first. The crate's rule takes
  the name as it is.
