# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.23.0] - 2026-12-25

### Added

- `PullRequest::closed_at`, read when `PrField::ClosedAt` is asked for. It is in
  `PrField::ALL`.

### Changed

- An empty `Target::hostname` names no host, so a value read from config can be
  passed as it is. It was refused.
- `api` reads an empty answer as JSON `null`, as `api_write` does. It was
  unreadable, and still is for a type `null` cannot be.
- `graphql_paginate` refuses a query that takes `$endCursor` but never selects
  `endCursor`, which gh would read one page of. The variable's name passed for
  the field.
- `RepoSlug::parse` drops only ASCII space around the text, as the TypeScript
  twin does.

### Fixed

- "API rate limit already exceeded", GitHub's words once the limit is spent, is
  `GhFailureKind::RateLimited`. Over GraphQL it was `Exit`, and with a 403
  `NotAuthenticated`, whose hint is to check the token's permission.
- A run stopped for writing more output than the run options allow, or one the
  runner lost track of, says so before gh's stderr. `GhError::detail` held the
  stderr alone.
- `graphql` and `graphql_paginate` also refuse a mutation or subscription that
  stands after a block string holding `\"""`, on the line after a comment ended
  by a carriage return alone, or right after a digit. A document with a string
  left open, which GitHub refuses, is refused if it holds either word anywhere.

## [0.22.0]

First release: the Rust twin of `@osdlc/typed-gh`, for part of its ground.

### Added

- `Gh`, a client that runs `gh` through a `command_seam::CommandRunner`, with a
  target repository and host, a deadline over many calls, and colour and
  prompts turned off.
- `verbs`: each call as data, with its command line and the reading of its
  output.
- Reads: `pr_view`, `pr_check_rollup`, `open_prs_for_branch`, `pr_commits`,
  `pr_reviews`, `pr_review_threads`, `issue_comments`, `repo_view`,
  `repo_owner` and `current_login`.
- Writes: `issue_comment_create`, `issue_comment_edit` and
  `commit_status_create`.
- `api`, `api_paginate`, `api_write`, `graphql`, `graphql_paginate` and `raw`
  for other calls.
  Paged reads pass `gh api --paginate` and not `--slurp`, and
  `parse_json_pages` reads what gh prints.
- Reads that may be incomplete say so or fail: `Listing::truncated`,
  `ReviewThread::comments_truncated`, labels past 100, a paged query that stops
  early.
- `graphql_paginate` pages one connection, so a nested one, inside a list,
  must fit in one page. A last page that leaves any connection with a next
  page fails the read, naming it.
- `Actor::login` ends in `[bot]` exactly for a bot.
- An `api` endpoint is filled from the target alone: `{branch}`, and gh's
  older `:owner`, `:repo` and `:branch`, are refused, since gh would fill them
  from the clone.
- A call about a repository is refused unless the target names one.
- A call through `gh api` (`api`, `api_paginate`, `api_write`, `graphql`,
  `graphql_paginate` and every typed call that reads or writes through them)
  sends the target's host in `GH_HOST`, not `--hostname`, which refuses a host
  with a port in every gh release. `Verb::env` holds `GH_HOST`, and
  `Verb::command_line`, and so every error's command line, starts with the
  variables the call sets: `GH_HOST=ghe.acme.com gh api user`.
- `tests/gh_releases.rs` runs every call with gh 2.4.0, 2.23.0, 2.45.0, 2.46.0
  and 2.106.1 against a fake GitHub API and checks each release gives the same
  answer. It runs when `TYPED_GH_RELEASES=1`; the README says how.
- `PullRequest` has `mergeable`, `merge_state_status`, `review_decision` and
  `merged_at`, GitHub's words. They are `None` unless the read asked for them:
  `pr_view_with(number, &[PrField::…])` (and `verbs::pr_view_with`) reads the
  ones named in the same one GraphQL query as `pr_view`, and `PrField::ALL`
  names all four. `pr_view` asks for none.
- `pr_commits`, `pr_reviews` and `issue_comments` name `per_page=100` in their
  endpoint, so `Verb::args` and the command line show it.
- The docs of `graphql_paginate` say to select the paged connection's
  `pageInfo` before any other `pageInfo`, nested in its `nodes` or not: gh
  pages by the first `pageInfo` it reads.
- A call stopped at the client's deadline (`Gh::with_deadline`), when that came
  before the call's own timeout, says "timed out: the time for its calls ran
  out (the client's deadline)". A call timeout that is not a whole number of
  seconds is given exactly, as Rust writes a `Duration`: `500ms`, `1.0004s`.
- `tests/conformance.rs` runs the typed-gh conformance suite,
  `packages/conformance/typed-gh/suite.json`, which the TypeScript package
  runs too: the command lines of `api` and `graphql`, the reading of their
  answers and of paged output, failure classification, the pull request
  `pr_view_with` reads, and the branch-name rule.
- `GhError`, with a `GhFailureKind`, the HTTP status, and whether gh looks too
  old for the call.
- The typed calls need no gh newer than 2.4.0: `pr_view`, `pr_view_with` and
  `pr_check_rollup` read over `gh api graphql`.
